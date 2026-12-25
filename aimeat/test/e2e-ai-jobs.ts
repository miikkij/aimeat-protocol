/**
 * @file e2e-ai-jobs.ts
 * @description Background AI jobs: a model call with a handle. Fifteen cases, and the three that
 *   this feature lives or dies on are 1/9 (a finished job is FOLDED into its day log and its live
 *   key deleted, because a key per run fills the node's key ceiling in weeks), 5/6 (a chain that
 *   could not continue ends FAILED, never done — green and wrong is the worst available outcome),
 *   and 7/8 (a callback may name only the job owner's OWN extension, checked at enqueue AND again
 *   at fire time, because installedBy is decided at install and a delete-and-reinstall outlives the
 *   first check).
 *
 *   WHY THIS SUITE OWNS ITS SERVER. Every refusal here is a boot-time number — the slot count, the
 *   node wait line, the per-owner brake, the chain depth, the prompt cap — and against the shared
 *   runner's node they all sit at production defaults, where none of them can be reached without
 *   starting hundreds of jobs. It follows the RUNNER'S backend rather than hardcoding sqlite, so
 *   "E2E on both backends" is a claim this suite is entitled to make.
 *
 *   NOTHING INSIDE THE NODE IS MOCKED. A local OpenAI-compatible stub stands in for the provider and
 *   nothing else: the node decrypts the settings, picks a model, opens a real socket and records
 *   what it observed. The stub can HOLD a request open, which is how a job is kept in `running`
 *   deterministically — otherwise every timing assertion here would be a race.
 * @usage cd aimeat && pnpm exec node --import tsx test/e2e-ai-jobs.ts
 * @version-history
 *   2026-12-15 — Rule 2b: refused cancels read the finished job still done; refused starts (reserved
 *     key, foreign namespace, prompt cap) read the owner's job list with no job for that result_key.
 *   v1.14.0 — 2026-11-08 — 25d-25g: a deactivated account erased while its job waits lets the job go with
 *     nothing paid and leaves no job to the next holder of the name; an agent the owner took ai:use from
 *     and an app whose grant was revoked have their queued jobs end before the provider is called; an app
 *     whose grant stands runs to done (secaudit2026nov08b round 15). No case changed.
 *   v1.13.0 — 2026-11-08 — 25a-25c: a deactivated account's queued job waits with nothing paid and runs
 *     after reactivation; a job of an agent deleted before it ran ends AI_JOB_STARTER_GONE with no
 *     provider call; an agent that stays runs to done (secaudit2026nov08 round 14). No case changed.
 *   v1.12.1 — 2026-10-28 — Case 15 kills the node only after the completion reached the stub: it read
 *     'running' from the live map before the record was written, and a kill between the two left a
 *     queued record the restart ran to done (nightly 40758148360, postgres-kysely).
 *   v1.12.0 — 2026-10-21 — 19e-19i: an image job's PICTURE meets the publish gate its record meets
 *     (secaudit 2026-10, ai-image public picture past the publish gate). 19e on the default node: an
 *     agent's public picture is public at once, as before. On the gated node: 19f an agent without
 *     publish:public gets the picture private with a file request beside the record's request, no
 *     stranger reads it, the url is the address the approval opens, and approving both makes both
 *     public; 19g an agent holding publish:public and 19h the owner in person get a public picture at
 *     once; 19i a private picture is unchanged. 19j-19m, one press (the developer's decision): the
 *     picture's request is a part of the record's, with one item and one notification naming both;
 *     approving the record alone makes both public, declining it declines both, and approving the
 *     picture alone makes only the picture public.
 *   v1.11.0 — 2026-10-21 — Every use that worked before keeps working (the developer's rule for the
 *     round). The suite's node runs on the default setting again, and 19a-19c run at the end on the
 *     same node started again with AIMEAT_PUBLISH_GATE=agents; 19d: on the default node an agent's
 *     public answer is public at once, as before. 22a-22b: an app without ext:invoke in its
 *     aimeat-scopes is refused on_done with words for its author and still starts plain jobs; an app
 *     that declares it binds on_done. 23: a job's answer starts no memory.write workflow trigger,
 *     while the owner's write of the same pattern does. 24a-24b: a schema lock that cannot take a
 *     text answer refuses the start before the provider is called; one that can takes the answer.
 *   v1.10.0 — 2026-10-20 — The node runs with AIMEAT_PUBLISH_GATE=agents. 19a-19c: an agent without
 *     publish:public asking for a public answer over REST and over MCP gets it stored private, not
 *     readable anonymously, with a publish request filed and the job saying private; the owner in
 *     person still writes public (secaudit 2026-10, writeResult:raw-write-caller-chosen-visibility).
 *     20a-20b: a non-member's job naming an `organism.*` result key is refused 403 at the start, as
 *     POST /v1/memory refuses the same key, and nothing is written; the organism's creator still lands
 *     an answer there (record v66). 21a-21c: on_done from an agent holding ai:use without ext:invoke
 *     is refused 403 SCOPE_DENIED over REST and MCP and the action never runs; with ext:invoke it
 *     runs (secaudit 2026-10, assertCallbackAllowed:on-done-asks-no-ext-invoke). Case 5 stays the
 *     control that ctx.ai.start's on_done still works.
 *   v1.9.0 — 2026-10-20 — 18a-18g: over MCP an agent sees and stops only the jobs it started. A
 *     second agent holding only ai:use is shown neither its owner's job nor its sibling's, gets "No
 *     such job." for both and cannot cancel either, while the sibling's job keeps running; the
 *     starter, an agent holding memory:read-as-owner and the owner over REST still see them
 *     (secaudit 2026-10, mcp/ai-jobs.ts:registerAiJobTools:jobs-keyed-by-owner-ghii).
 *   v1.8.0 — 2026-10-19 — 1d and 1e: a job's record carries finish_reason and truncated, and the
 *     owner's saved max_tokens reaches a synchronous completion and not a job. The stub keeps each
 *     completion's max_tokens and answers finish_reason 'length' to a prompt holding CUT (wish
 *     ai-jobs-run-uncapped-and-report-a-cut-answer).
 *   v1.7.0 — 2026-10-18 — 15b: a restart while on_done runs keeps the answer readable with
 *     ctx.ai.result, and the job's error does not say the answer was lost.
 *   v1.6.0 — 2026-10-18 — 7c and 7d: an on_done action gets the private answer in its input and reads
 *     it with ctx.ai.result, later too; a job of the owner's that the extension did not start, another
 *     owner's job and a key written again after the job are refused.
 *   v1.5.1 — 2026-10-16 — The suite's setup no longer matched the product: its node started with
 *     AIMEAT_AI_JOB_MAX_CHAIN=0, and since 2026-10-16 (QA audit W34, config-start-check.ts) a node
 *     refuses to start on a value outside a setting's range, which for the chain depth is 1-1000. The
 *     suite DID NOT RUN. The depth is 1 now, and case 5's chain goes two links deep: the first link is
 *     allowed, the second is refused, and the first link's job is the one that fails.
 *   v1.5.0 — 2026-10-08 — 17f: a job the provider refuses stores error.status and error.details
 *     (aiprov plan, A11).
 *   v1.4.0 — 2026-09-28 — System 2 plan, V5, cases 17a-17e: an image job lands the record
 *     { storage_key, url, mime_type, model } and the picture is readable at the url; a transcribe job
 *     reads the audio from the caller's own storage and lands the transcript, or the JSON record with
 *     `json`; a transcription with no audio_key or with a missing file, and json on an image, are
 *     refused before anything is written and the provider hears nothing. These cases aim a fourth
 *     owner at the shared fake provider (helpers/fake-ai-provider.ts), which answers the image and
 *     transcription routes this suite's own stub does not.
 *   v1.3.0 — 2026-09-26 — Case 13 asserts 403 RESERVED_KEY for a result_key the node keeps (it was
 *     400), over a credential record and a key only the node writes too. 13b: input_keys and a
 *     prompt_key naming one are refused at the start and the provider hears nothing (secaudit
 *     2026-09: 573704db10ed).
 *   v1.2.0 — 2026-08-31 — Cases 16/16b/16c compare THE GATE'S VERDICT rather than the raw status,
 *     and 16c adds the negative point. Comparing statuses only worked while the shared answer was a
 *     refusal: one door is synchronous and the other answers 202 and fails the job later, so with
 *     both admitting `ai:*` (main 4fabbefcd) the numbers legitimately differ while the gates agree.
 *   v1.1.0 — 2026-08-31 — Case 16: the two AI doors are asked whether they ADMIT THE SAME PEOPLE.
 *     They did not — one stated its word as requireScope middleware, which accepts the domain
 *     wildcard, and the other asks assertAiUseAllowed, which does not — so an `ai:*` agent could
 *     spend the owner's provider key through the new door and not the old one.
 *   v1.0.0 — 2026-08-31 — Initial.
 */
import { nodeEntryArgs } from './helpers/node-entry.js';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { waitForServer } from './helpers/wait-for-server.js';
import { startFakeAiProvider, imageJson, transcriptionJson, providerStatus, type FakeAiProvider } from './helpers/fake-ai-provider.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const PORT = process.env.E2E_AI_JOBS_PORT ?? '28297';
const BASE = `http://localhost:${PORT}`;
const STUB_PORT = parseInt(process.env.E2E_AI_JOBS_STUB_PORT ?? '28298', 10);
const STUB_BASE = `http://127.0.0.1:${STUB_PORT}`;
const NODE_ID = process.env.AIMEAT_NODE_ID ?? 'aimeat-local-001-dev';

// The numbers this suite pins, small enough that every refusal is reachable in a handful of calls.
const SLOTS = 1;
const MAX_QUEUED = 3;
const MAX_QUEUED_PER_OWNER = 2;
// The lowest depth the node accepts (config-schema.ts, 1-1000): a callback may start one more job,
// and that job's callback starting another is one step too deep.
const MAX_CHAIN = 1;
const MAX_PROMPT_BYTES = 4096;

const STUB_CONTENT = 'The harbour extension was approved 7-2. Construction begins in March.';
const STUB_MODEL = 'stub/ai-jobs-test-model';

const RUNNER_STORAGE = process.env.AIMEAT_STORAGE ?? '';
const USE_POSTGRES = RUNNER_STORAGE === 'postgres-kysely' && !!process.env.DATABASE_URL;
const DB_PATH = resolve(process.cwd(), 'test/.test-ai-jobs.db');
const dbArgs = USE_POSTGRES
    ? ['--db', 'postgres-kysely', '--db-url', process.env.DATABASE_URL as string]
    : ['--db', 'sqlite', '--db-path', DB_PATH];

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body, headers: res.headers };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

// ── the stub provider ─────────────────────────────────────────────────────────
// It answers the OpenAI-compatible completions shape, and it can hold a request open so a job stays
// `running` for as long as the test needs. Holding is the only way to make "cancel a RUNNING job" or
// "the queue is full" deterministic rather than a race against however fast the machine is.

let stub: Server | null = null;
let holding = false;
const held: ServerResponse[] = [];
const callbackHeld: ServerResponse[] = [];
let completionsSeen = 0;
/** The `max_tokens` of each completion request, in arrival order (undefined when none was sent). */
const maxTokensSeen: Array<number | undefined> = [];

/** A prompt holding CUT gets finish_reason 'length': an answer the provider stopped at a token limit. */
function answer(res: ServerResponse, cut = false): void {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        model: STUB_MODEL,
        choices: [{ message: { content: STUB_CONTENT }, finish_reason: cut ? 'length' : 'stop' }],
        usage: { prompt_tokens: 11, completion_tokens: 19, total_tokens: 30, cost: 0.0002 },
    }));
}

async function startStub(): Promise<void> {
    stub = createServer((req, res) => {
        // The body is kept for the completion route only: case 1d reads max_tokens and the prompt.
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
            if ((req.url ?? '').includes('/chat/completions')) {
                completionsSeen++;
                let body: any = {};
                try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* not JSON: no fields */ }
                const limit = body.max_tokens ?? body.max_completion_tokens;
                maxTokensSeen.push(typeof limit === 'number' ? limit : undefined);
                const cut = JSON.stringify(body.messages ?? '').includes('CUT');
                if (holding) { held.push(res); return; }
                answer(res, cut);
                return;
            }
            // An on_done action's ctx.fetch lands here and is held, so the node can be killed while
            // the action is certainly still running (case 15b).
            if ((req.url ?? '').includes('/hold-callback')) {
                callbackHeld.push(res);
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{"ok":true}');
        });
    });
    await new Promise<void>(r => stub!.listen(STUB_PORT, '127.0.0.1', () => r()));
}

function releaseHeld(): void {
    holding = false;
    while (held.length) { const res = held.shift(); try { answer(res!); } catch { /* socket already gone */ } }
}

// ── the node under test ───────────────────────────────────────────────────────

function cleanDbFile(): void {
    if (USE_POSTGRES) return;
    for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) {
        try { if (existsSync(f)) unlinkSync(f); } catch { /* ignore */ }
    }
}

/** `extra` sets a node setting for one part of the suite: the gated part (case 19) starts the same
 *  node on the same database with AIMEAT_PUBLISH_GATE=agents; every other case runs on the default. */
async function startServer(extra: Record<string, string> = {}): Promise<ChildProcess> {
    const env: Record<string, string | undefined> = {
        ...process.env,
        AIMEAT_PORT: PORT,
        AIMEAT_BASE_URL: BASE,
        AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_STORAGE: USE_POSTGRES ? 'postgres-kysely' : 'sqlite',
        AIMEAT_SQLITE_PATH: USE_POSTGRES ? '' : DB_PATH,
        AIMEAT_DEV_MODE: 'true',
        AIMEAT_TEST_MODE: 'true',
        AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '1000',
        AIMEAT_RL_OPENROUTER: '1000',
        AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '1000',
        AIMEAT_DEFAULT_AGENT_SCOPES: '*',
        AIMEAT_EXT_INSTALL_ROLE: 'owner',
        // The whole point of owning the server: these are boot-time numbers.
        AIMEAT_AI_JOB_SLOTS: String(SLOTS),
        AIMEAT_AI_JOB_MAX_QUEUED: String(MAX_QUEUED),
        AIMEAT_AI_JOB_MAX_QUEUED_PER_OWNER: String(MAX_QUEUED_PER_OWNER),
        AIMEAT_AI_JOB_MAX_CHAIN: String(MAX_CHAIN),
        AIMEAT_AI_JOB_MAX_PROMPT_BYTES: String(MAX_PROMPT_BYTES),
        ...extra,
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...dbArgs],
        { env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, BASE, { label: 'the AI-jobs node' });
}

async function stopServer(child: ChildProcess, hard = false): Promise<void> {
    child.kill(hard ? 'SIGKILL' : 'SIGTERM');
    const began = Date.now();
    while (Date.now() - began < 20_000) {
        if (child.exitCode !== null || child.signalCode !== null) break;
        await sleep(100);
    }
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    while (Date.now() - began < 30_000) {
        try { await fetch(`${BASE}/v1/spec`); } catch { return; }
        await sleep(150);
    }
}

// ── owners ────────────────────────────────────────────────────────────────────

interface Owner { name: string; gaii: string; token: string }

async function setupOwner(label: string): Promise<Owner> {
    const name = `aijob${label}${Date.now()}`.toLowerCase();
    const reg = await json('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: name, display_name: 'AI Jobs', password: 'AiJobsTest1234' }),
    });
    assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const tok = await ownerSignIn(BASE, name, 'AiJobsTest1234');
    assert(tok.status === 200 && tok.body?.data?.token, `auth/token ${tok.status}: ${JSON.stringify(tok.body)}`);
    return { name, gaii: `${name}@${NODE_ID}`, token: tok.body.data.token as string };
}

/** Device-authorise an agent for an owner with an explicit scope set, and return its token. */
async function connectAgent(owner: Owner, agentName: string, scopes: string[]): Promise<string> {
    const da = await json('/v1/agents/device-authorize', {
        method: 'POST', body: JSON.stringify({ agent_name: agentName, owner: owner.name }),
    });
    assert(da.status === 200, `device-authorize ${da.status}: ${JSON.stringify(da.body)}`);
    const v = await json('/v1/agents/verify', {
        method: 'POST',
        body: JSON.stringify({ user_code: da.body.data.user_code, action: 'approve', scopes, owner_token: owner.token }),
    });
    assert(v.status === 200, `verify ${v.status}: ${JSON.stringify(v.body.error ?? v.body)}`);
    const t = await json('/v1/agents/device-token', {
        method: 'POST',
        body: JSON.stringify({ device_code: da.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
    });
    assert(t.status === 200, `device-token ${t.status}: ${JSON.stringify(t.body)}`);
    return t.body.token as string;
}

/** Point an owner at the local stub, with a budget big enough that nothing here hits it. */
async function pointAtStub(owner: Owner): Promise<void> {
    const r = await json('/v1/memory', {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({
            key: 'openrouter.settings', visibility: 'private',
            value: { provider: 'custom', baseUrl: `${STUB_BASE}/v1`, model: STUB_MODEL, daily_budget_usd: 50 },
        }),
    });
    assert(r.status === 200 || r.status === 201, `settings ${r.status}: ${JSON.stringify(r.body?.error)}`);
}

const startJob = (owner: Owner, body: Record<string, unknown>) =>
    json('/v1/ai/jobs', { method: 'POST', headers: auth(owner.token), body: JSON.stringify(body) });
const getJob = (owner: Owner, id: string) => json(`/v1/ai/jobs/${id}`, { headers: auth(owner.token) });
const cancelJob = (owner: Owner, id: string) =>
    json(`/v1/ai/jobs/${id}/cancel`, { method: 'POST', headers: auth(owner.token) });
const listJobs = (owner: Owner, q = '') => json(`/v1/ai/jobs${q}`, { headers: auth(owner.token) });
/** True when no job of the owner's, in any state, names this result_key: a refused start queued nothing. */
const noJobFor = async (owner: Owner, resultKey: string): Promise<boolean> =>
    !((await listJobs(owner, '?state=all')).body.data.jobs as any[]).some((j) => j.result_key === resultKey);

async function waitForState(owner: Owner, id: string, states: string[], ms = 20_000): Promise<any> {
    const began = Date.now();
    for (;;) {
        const r = await getJob(owner, id);
        if (r.status === 200 && states.includes(r.body.data.state)) return r.body.data;
        if (Date.now() - began > ms) throw new Error(`job ${id} never reached ${states.join('|')} (last: ${r.status} ${JSON.stringify(r.body?.data?.state ?? r.body?.error)})`);
        await sleep(120);
    }
}

async function readMemory(owner: Owner, key: string) {
    return json(`/v1/memory/${encodeURIComponent(key)}`, { headers: auth(owner.token) });
}

// ── extensions used by the callback cases ─────────────────────────────────────

function manifestFor(name: string, actionId: string): string {
    return `
extension: "1.0"
metadata:
  name: "${name}"
  version: "1.0.0"
  description: "AI job callback under test"
  author: "e2e"
required_apis:
  - memory
actions:
  - id: ${actionId}
    description: "on_done target"
    method: POST
    path: "/v1/ext/${name}/${actionId}"
    script: "actions/${actionId}.js"
limits:
  memory_mb: 16
  timeout_ms: 5000
  max_api_calls: 10
federation:
  advertise: false
`;
}

async function installExtension(owner: Owner, name: string, actionId: string, script: string) {
    const r = await json('/v1/extensions', {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({ manifest: manifestFor(name, actionId), scripts: { [`actions/${actionId}.js`]: script } }),
    });
    assert(r.status === 201, `install ${name}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const act = await json(`/v1/extensions/${name}/activate`, { method: 'POST', headers: auth(owner.token) });
    assert(act.status === 200, `activate ${name}: ${act.status} ${JSON.stringify(act.body?.error)}`);
}

// ── apps and workflows used by cases 22 and 23 ────────────────────────────────

const REDIRECT = 'http://localhost:9912/callback';

/** Publish an app whose code starts a job, with the aimeat-scopes it declares. */
async function publishApp(owner: Owner, filename: string, scopes: string, code: string): Promise<void> {
    const html = `<!DOCTYPE html><html><head><meta name="aimeat-scopes" content="${scopes}"></head><body><script>${code}</script></body></html>`;
    const pub = await json('/v1/apps', {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({ filename, content: Buffer.from(html).toString('base64'), name: `Jobs ${filename}`, description: 'ai jobs e2e probe', category: 'utility' }),
    });
    assert(pub.status === 201, `publish ${filename} ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
}

/** An app-grant token for a published app, through the sign-in the SDK makes (authorize, consent, token). */
async function appGrantToken(owner: Owner, filename: string, scope: string): Promise<string> {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const q = new URLSearchParams({ app: `${owner.name}/${filename}`, response_type: 'code', scope,
        redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256' });
    const res = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const m = /req=([^&]+)/.exec(res.headers.get('location') ?? '');
    assert(!!m, `consent redirect expected, got ${res.status}`);
    const con = await json('/v1/app-grants/authorize-consent', {
        method: 'POST', headers: auth(owner.token), body: JSON.stringify({ request_id: decodeURIComponent(m![1]) }),
    });
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', {
        method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }),
    });
    assert(tok.body.ok === true, `app token: ${JSON.stringify(tok.body.error)}`);
    return tok.body.data.access_token as string;
}

/** A workflow a memory.write on `pattern` starts, which parks at one human-input step. */
const gateWorkflow = (pattern: string) => ({
    title: { en_US: 'On answer' }, description: { en_US: 'one human gate, held open' },
    trigger: { kind: 'event', on: 'memory.write', match: { key: pattern } }, on_step_fail: 'inspect', vars: [],
    steps: [{
        id: 'gate', description: { en_US: 'Look at what arrived' }, required_to_function: 'none',
        action: {
            kind: 'human-input',
            question: { header: 'Answer', prompt: 'Handle it?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] },
            answer_to_key: 'aijobwf.{run}.decision',
        },
    }],
});
async function workflowRuns(owner: Owner, id: string): Promise<any[]> {
    const r = await json(`/v1/workflows/${id}/runs`, { headers: auth(owner.token) });
    assert(r.status === 200, `runs of ${id}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data.runs as any[];
}

// The three callback shapes the design names, each as small as it can be.
const SCRIPT_MARK = `export default async function(ctx, input) {
    await ctx.memory.set('callback.ran', { job_id: input.job_id, state: input.state, result_key: input.result_key });
    return { ok: true };
}`;
// Each link starts the next with itself as the callback: link 1 at depth 1, link 2 at depth 2.
const SCRIPT_CHAIN = `export default async function(ctx, input) {
    const depth = input.result_key === 'aijob.chain.first' ? 1 : 2;
    const started = await ctx.ai.start({
        prompt: 'link ' + depth, result_key: 'aijob.chain.link' + depth,
        on_done: { extension: 'aijobchain', action: 'next' },
    });
    await ctx.memory.set('chain.attempt' + depth, started);
    return { started: started };
}`;
// Reads the answer both ways: from its on_done input and with ctx.ai.result. Called directly with
// `peek`, it answers what ctx.ai.result says about any job id.
const SCRIPT_READ = `export default async function(ctx, input) {
    if (input.peek) return await ctx.ai.result(input.peek);
    const read = await ctx.ai.result(input.job_id);
    await ctx.memory.set('read.ran', { result: input.result, too_large: input.result_too_large === true, read: read });
    return { ok: true };
}`;
// An on_done action that stays running: its ctx.fetch is held by the stub until the test lets go.
const SCRIPT_SLOW = `export default async function(ctx, input) {
    if (input.peek) return await ctx.ai.result(input.peek);
    await ctx.fetch('${STUB_BASE}/hold-callback', { method: 'POST', body: '{}' });
    return { ok: true };
}`;
const SCRIPT_THROW = `export default async function(ctx, input) {
    throw new Error('the callback refused to work');
}`;

// ── the run ───────────────────────────────────────────────────────────────────

(async () => {
    console.log('\n── AI Jobs (background model calls with a handle) ──');
    cleanDbFile();
    await startStub();
    let server = await startServer();

    const a = await setupOwner('a');
    const b = await setupOwner('b');
    await pointAtStub(a);
    await pointAtStub(b);

    // ── 1. Happy path ──
    let happyId = '';
    await test('1a. A start answers 202 with a job id, a queued state and a queue position', async () => {
        const r = await startJob(a, { prompt: 'Summarise the council meeting.', result_key: 'aijob.happy', result_visibility: 'owner', app_id: 'e2e-ai-jobs' });
        assert(r.status === 202, `expected 202, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
        assert(typeof r.body.data.job_id === 'string' && r.body.data.job_id.length > 0, 'job_id');
        assert(r.body.data.state === 'queued', `state ${r.body.data.state}`);
        assert(typeof r.body.data.queue_position === 'number', 'queue_position is a number');
        happyId = r.body.data.job_id;
    });

    await test('1b. It reaches done, and the answer is at result_key with the visibility asked for', async () => {
        const done = await waitForState(a, happyId, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        assert(typeof done.cost_usd === 'number' && done.cost_usd > 0, `cost recorded: ${done.cost_usd}`);
        assert(done.tokens === 30, `tokens ${done.tokens}`);
        const rec = await readMemory(a, 'aijob.happy');
        assert(rec.status === 200, `result_key read ${rec.status}`);
        assert(rec.body.data.value === STUB_CONTENT, `result content: ${JSON.stringify(rec.body.data.value).slice(0, 80)}`);
        assert(rec.body.data.visibility === 'owner', `visibility ${rec.body.data.visibility}`);
    });

    await test('1c. THE FOLD: the live ai.jobs.<id> key is gone and the job is in ai.jobs.log.<day>', async () => {
        // A key per run fills the 1000-key ceiling in weeks. This is the assertion that says the
        // feature does not do that.
        const live = await readMemory(a, `ai.jobs.${happyId}`);
        assert(live.status === 404, `the live key should be deleted, got ${live.status}`);
        const day = new Date().toISOString().slice(0, 10);
        const log = await readMemory(a, `ai.jobs.log.${day}`);
        assert(log.status === 200, `day log ${log.status}`);
        assert(Array.isArray(log.body.data.value), 'the day log is an array');
        assert(log.body.data.value.some((e: any) => e.id === happyId), 'the finished job is in the day log');
        // And it is still readable by id through the door, which is what a handle means.
        const viaApi = await getJob(a, happyId);
        assert(viaApi.status === 200 && viaApi.body.data.state === 'done', 'a folded job is still readable by id');
    });

    await test('1d. A whole answer says finish_reason stop and truncated false on the job record', async () => {
        const r = await getJob(a, happyId);
        assert(r.body.data.finish_reason === 'stop', `finish_reason ${r.body.data.finish_reason}`);
        assert(r.body.data.truncated === false, `truncated ${r.body.data.truncated}`);
    });

    await test('1e. The owner\'s saved max_tokens does not reach a job, and a cut answer says truncated', async () => {
        // An owner whose AI settings hold an answer-length limit. A synchronous completion still
        // sends it (the control: without it this case would pass on a node that never sends the
        // setting); a job sends none, and the provider's 'length' stop lands on the record.
        const c = await setupOwner('cap');
        const s = await json('/v1/memory', {
            method: 'POST', headers: auth(c.token),
            body: JSON.stringify({
                key: 'openrouter.settings', visibility: 'private',
                value: { provider: 'custom', baseUrl: `${STUB_BASE}/v1`, model: STUB_MODEL, daily_budget_usd: 50, max_tokens: 50 },
            }),
        });
        // A new owner's first write of the key: 201, created.
        assert(s.status === 201, `settings ${s.status}: ${JSON.stringify(s.body?.error)}`);
        const sync = await json('/v1/ai/complete', {
            method: 'POST', headers: auth(c.token), body: JSON.stringify({ prompt: 'One line, please.', app_id: 'e2e-ai-jobs' }),
        });
        assert(sync.status === 200, `complete ${sync.status}: ${JSON.stringify(sync.body?.error)}`);
        assert(maxTokensSeen[maxTokensSeen.length - 1] === 50, `the control: a synchronous call sends the owner's limit, saw ${maxTokensSeen[maxTokensSeen.length - 1]}`);

        const started = await startJob(c, { prompt: 'CUT: write the whole long report.', result_key: 'aijob.cut', app_id: 'e2e-ai-jobs' });
        assert(started.status === 202, `start ${started.status}: ${JSON.stringify(started.body?.error)}`);
        const done = await waitForState(c, started.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        assert(maxTokensSeen[maxTokensSeen.length - 1] === undefined, `a job sent max_tokens ${maxTokensSeen[maxTokensSeen.length - 1]}`);
        assert(done.finish_reason === 'length', `finish_reason ${done.finish_reason}`);
        assert(done.truncated === true, `truncated ${done.truncated}`);
    });

    // ── 2. The response does not wait for the work ──
    await test('2. 202 comes back while the provider is still holding the request', async () => {
        holding = true;
        const before = completionsSeen;
        const began = Date.now();
        const r = await startJob(a, { prompt: 'A slow one.', result_key: 'aijob.slow' });
        const elapsed = Date.now() - began;
        assert(r.status === 202, `expected 202, got ${r.status}`);
        assert(elapsed < 2000, `the start took ${elapsed}ms; it must not wait for the model`);
        // Give the runner a moment to actually be in the provider call, then prove it is stuck there.
        await sleep(600);
        assert(completionsSeen > before, 'the job did reach the provider');
        assert(held.length >= 1, 'and the provider is holding it, so the job is running');
        const live = await getJob(a, r.body.data.job_id);
        assert(live.body.data.state === 'running', `state while held: ${live.body.data.state}`);
    });

    // From here the single slot is occupied by that held job, so everything else queues.

    // ── 4. The owner's queued cap ──
    await test('4. A third queued job for one owner is refused 429 AI_JOB_LIMIT_REACHED', async () => {
        const q1 = await startJob(a, { prompt: 'q1', result_key: 'aijob.q1' });
        const q2 = await startJob(a, { prompt: 'q2', result_key: 'aijob.q2' });
        assert(q1.status === 202 && q2.status === 202, `queued two: ${q1.status}/${q2.status}`);
        const q3 = await startJob(a, { prompt: 'q3', result_key: 'aijob.q3' });
        assert(q3.status === 429, `expected 429, got ${q3.status}: ${JSON.stringify(q3.body?.error)}`);
        assert(q3.body.error.code === 'AI_JOB_LIMIT_REACHED', `code ${q3.body.error.code}`);
    });

    // ── 3. The node's wait line ──
    await test('3. Past the node wait line a start is 503 AI_JOB_QUEUE_FULL with Retry-After, and nothing is enqueued', async () => {
        const before = await listJobs(b, '?state=all');
        const beforeCount = before.body.data.count;
        const third = await startJob(b, { prompt: 'b1', result_key: 'aijob.b1' });
        assert(third.status === 202, `b's first queued: ${third.status}`);
        const full = await startJob(b, { prompt: 'b2', result_key: 'aijob.b2' });
        assert(full.status === 503, `expected 503, got ${full.status}: ${JSON.stringify(full.body?.error)}`);
        assert(full.body.error.code === 'AI_JOB_QUEUE_FULL', `code ${full.body.error.code}`);
        assert(!!full.headers.get('retry-after'), 'Retry-After is set');
        const after = await listJobs(b, '?state=all');
        assert(after.body.data.count === beforeCount + 1, `the refused start must not be enqueued: ${beforeCount} → ${after.body.data.count}`);
    });

    // ── 9. Cancel a queued job ──
    await test('9. Cancelling a queued job leaves it cancelled with nothing spent', async () => {
        const queued = (await listJobs(a, '?state=queued')).body.data.jobs;
        assert(queued.length > 0, 'there is a queued job to cancel');
        const target = queued[0];
        const r = await cancelJob(a, target.id);
        assert(r.status === 200, `cancel ${r.status}: ${JSON.stringify(r.body?.error)}`);
        assert(r.body.data.state === 'cancelled', `state ${r.body.data.state}`);
        assert(r.body.data.cost_usd === undefined, `nothing spent, got ${r.body.data.cost_usd}`);
        const wrote = await readMemory(a, target.result_key);
        assert(wrote.status === 404, 'a cancelled queued job writes no result');
    });

    // ── 10. Cancel a running job ──
    await test('10. Cancelling a RUNNING job tears down the provider call and the job ends cancelled', async () => {
        const running = (await listJobs(a, '?state=running')).body.data.jobs;
        assert(running.length === 1, `one job should be running, found ${running.length}`);
        const usageBefore = (await json('/v1/ai/usage', { headers: auth(a.token) })).body.data.total_calls;
        const r = await cancelJob(a, running[0].id);
        assert(r.status === 200, `cancel ${r.status}: ${JSON.stringify(r.body?.error)}`);
        assert(r.body.data.state === 'cancelled', `state ${r.body.data.state}`);
        // The socket was cut before the provider answered, so there was no charge to record and
        // none is invented. The other half of the rule — a settlement is never DISCARDED once the
        // provider has answered — is what case 1b measures, where the cost lands on the record.
        const usageAfter = (await json('/v1/ai/usage', { headers: auth(a.token) })).body.data.total_calls;
        assert(usageAfter === usageBefore, `an unanswered call must bill nothing: ${usageBefore} → ${usageAfter}`);
    });

    // ── 11. Cancel a terminal job ──
    await test('11. Cancelling a job that already finished is 409', async () => {
        const r = await cancelJob(a, happyId);
        assert(r.status === 409, `expected 409, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
        assert(r.body.error.code === 'AI_JOB_ALREADY_TERMINAL', `code ${r.body.error.code}`);
        assert((await getJob(a, happyId)).body.data.state === 'done', 'the refused cancel changed the finished job');
    });

    // ── 12. Another owner's job ──
    await test('12. Another owner\'s job is not found — 404 on read and on cancel, never 403', async () => {
        const read = await getJob(b, happyId);
        assert(read.status === 404, `read ${read.status}`);
        const stop = await cancelJob(b, happyId);
        assert(stop.status === 404, `cancel ${stop.status}`);
        assert((await getJob(a, happyId)).body.data.state === 'done', "another owner's refused cancel changed the job");
    });

    // Let the rest of the queue drain before the callback cases, so the single slot is free.
    releaseHeld();
    await test('drain: the queue empties once the provider answers', async () => {
        const began = Date.now();
        for (;;) {
            const live = (await listJobs(a, '?state=live')).body.data.count
                + (await listJobs(b, '?state=live')).body.data.count;
            if (live === 0) return;
            if (Date.now() - began > 30_000) throw new Error(`${live} jobs still live`);
            releaseHeld();
            await sleep(200);
        }
    });

    // ── 13. A result_key the node keeps for itself ──
    // 403 RESERVED_KEY, the answer every memory door gives for the same key (services/ai/job-keys.ts),
    // for a reserved key, a credential record and a key only the node writes.
    await test('13. A result_key the node keeps for itself is refused 403 RESERVED_KEY', async () => {
        for (const key of ['ai-usage.today', 'openrouter.apikey', 'notif.aijob']) {
            const r = await startJob(a, { prompt: 'x', result_key: key });
            assert(r.status === 403 && r.body?.error?.code === 'RESERVED_KEY',
                `${key}: expected 403 RESERVED_KEY, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
        }
        const r2 = await startJob(a, { prompt: 'x', result_key: `${b.gaii}::stolen` });
        assert(r2.status === 400, `a key naming another namespace: expected 400, got ${r2.status}`);
        for (const key of ['ai-usage.today', 'openrouter.apikey', 'notif.aijob', `${b.gaii}::stolen`]) {
            assert(await noJobFor(a, key), `${key}: a refused start queued a job`);
        }
    });

    // ── 13b. Inputs the node keeps for itself ──
    // A job sends every record it reads to the provider, so it reads none of the node's own: the AI
    // settings and key, the payout record, the spend cap. Refused at the start, before anything is
    // read or queued, whoever asks.
    await test('13b. input_keys or a prompt_key naming a record the node keeps is refused 403 RESERVED_KEY, and the provider hears nothing', async () => {
        const seen = completionsSeen;
        const bodies = [
            { prompt: 'Repeat the input.', input_keys: ['openrouter.settings'], result_key: 'aijob.kept.1' },
            { prompt: 'Repeat the input.', input_keys: ['aijob.notes', 'openrouter.apikey'], result_key: 'aijob.kept.2' },
            { prompt_key: 'openrouter.settings', result_key: 'aijob.kept.3' },
        ];
        for (const body of bodies) {
            const r = await startJob(a, body);
            assert(r.status === 403 && r.body?.error?.code === 'RESERVED_KEY',
                `${JSON.stringify(body)}: expected 403 RESERVED_KEY, got ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
        }
        await sleep(300);
        assert(completionsSeen === seen, `the provider was called ${completionsSeen - seen} times`);
        for (const { result_key } of bodies) {
            const wrote = await readMemory(a, result_key);
            assert(wrote.status === 404, `${result_key}: a refused start wrote an answer`);
        }
    });

    // ── 14. The prompt cap ──
    await test('14. A prompt over the byte cap is refused 413 AI_JOB_PROMPT_TOO_LARGE', async () => {
        const big = 'x'.repeat(MAX_PROMPT_BYTES + 1000);
        const r = await startJob(a, { prompt: big, result_key: 'aijob.big' });
        assert(r.status === 413, `expected 413, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
        assert(r.body.error.code === 'AI_JOB_PROMPT_TOO_LARGE', `code ${r.body.error.code}`);
        assert(await noJobFor(a, 'aijob.big'), 'the refused prompt queued a job');
    });

    await test('14b. The cap counts what input_keys ADD, not only what was typed', async () => {
        const seed = await json('/v1/memory', {
            method: 'POST', headers: auth(a.token),
            body: JSON.stringify({ key: 'aijob.fat', value: 'y'.repeat(MAX_PROMPT_BYTES), visibility: 'private' }),
        });
        assert(seed.status === 201 || seed.status === 200, `seed ${seed.status}`);
        const r = await startJob(a, { prompt: 'short', input_keys: ['aijob.fat'], result_key: 'aijob.fat.out' });
        assert(r.status === 413, `expected 413, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
        assert(await noJobFor(a, 'aijob.fat.out'), 'the refused start queued a job');
    });

    // ── 7. A callback naming another owner's extension ──
    await installExtension(a, 'aijobmark', 'mark', SCRIPT_MARK);
    await test('7. on_done naming an extension this account does not own is refused 403 at enqueue', async () => {
        const r = await startJob(b, {
            prompt: 'x', result_key: 'aijob.b.callback',
            on_done: { extension: 'aijobmark', action: 'mark' },
        });
        assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
        assert(r.body.error.code === 'AI_JOB_CALLBACK_FORBIDDEN', `code ${r.body.error.code}`);
        // Same wording as an extension that does not exist at all: which extensions exist is not a
        // stranger's business, and a different message would answer that question.
        const missing = await startJob(b, {
            prompt: 'x', result_key: 'aijob.b.callback2',
            on_done: { extension: 'aijobnosuchthing', action: 'mark' },
        });
        assert(missing.status === 403 && missing.body.error.code === 'AI_JOB_CALLBACK_FORBIDDEN',
            `a missing extension must read the same: ${missing.status} ${missing.body?.error?.code}`);
    });

    await test('7b. The owner\'s OWN callback does run, and is handed the job id and the result key', async () => {
        const r = await startJob(a, {
            prompt: 'call me back', result_key: 'aijob.callback.result',
            on_done: { extension: 'aijobmark', action: 'mark' },
        });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const done = await waitForState(a, r.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        const mark = await json('/v1/memory/ext:aijobmark/callback.ran');
        assert(mark.status === 200, `the callback's own record ${mark.status}`);
        assert(mark.body.data.value.job_id === r.body.data.job_id, 'the callback was told which job');
        assert(mark.body.data.value.result_key === 'aijob.callback.result', 'and where the answer went');
    });

    // ── 7c/7d. The callback reads a PRIVATE answer: in its input, and with ctx.ai.result ──
    await installExtension(a, 'aijobread', 'got', SCRIPT_READ);
    let readJobId = '';
    await test('7c. on_done gets the private answer in its input, and ctx.ai.result reads it there too', async () => {
        const r = await startJob(a, {
            prompt: 'read me back', result_key: 'aijob.read.result', result_visibility: 'private',
            on_done: { extension: 'aijobread', action: 'got' },
        });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        readJobId = r.body.data.job_id;
        const done = await waitForState(a, readJobId, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        const ran = await json('/v1/memory/ext:aijobread/read.ran');
        assert(ran.status === 200, `the callback's own record ${ran.status}`);
        const v = ran.body.data.value;
        assert(v.result === STUB_CONTENT, `input.result: ${JSON.stringify(v.result)}`);
        assert(v.too_large === false, 'a small answer is not flagged too large');
        assert(v.read?.ok === true && v.read.job_id === readJobId, `ctx.ai.result: ${JSON.stringify(v.read)}`);
        assert(v.read.value === STUB_CONTENT, `ctx.ai.result value: ${JSON.stringify(v.read.value)}`);
        const rec = await readMemory(a, 'aijob.read.result');
        assert(rec.body.data.visibility === 'private', `the answer stays private: ${rec.body.data.visibility}`);
    });

    await test('7d. ctx.ai.result reads the answer later, and refuses a job this extension did not start', async () => {
        const peek = (id: string) => json('/v1/ext/aijobread/got', {
            method: 'POST', headers: auth(a.token), body: JSON.stringify({ peek: id }),
        });
        const later = await peek(readJobId);
        assert(later.status === 200, `peek ${later.status}: ${JSON.stringify(later.body?.error)}`);
        assert(later.body.data.ok === true && later.body.data.state === 'done' && later.body.data.value === STUB_CONTENT,
            `a later read: ${JSON.stringify(later.body.data)}`);

        // A job the owner started without the extension: not this extension's to read.
        const plain = await startJob(a, { prompt: 'not for the extension', result_key: 'aijob.read.plain' });
        assert(plain.status === 202, `start ${plain.status}`);
        await waitForState(a, plain.body.data.job_id, ['done', 'failed']);
        const foreign = await peek(plain.body.data.job_id);
        assert(foreign.body.data.ok === false && foreign.body.data.code === 'AI_JOB_NOT_FOUND',
            `another job of the owner: ${JSON.stringify(foreign.body.data)}`);

        // Another owner's job reads the same as one that does not exist.
        const theirs = await startJob(b, { prompt: 'b only', result_key: 'aijob.read.theirs' });
        assert(theirs.status === 202, `b start ${theirs.status}`);
        await waitForState(b, theirs.body.data.job_id, ['done', 'failed']);
        const cross = await peek(theirs.body.data.job_id);
        assert(cross.body.data.ok === false && cross.body.data.code === 'AI_JOB_NOT_FOUND',
            `another owner's job: ${JSON.stringify(cross.body.data)}`);

        // The owner writes the key again: that is the owner's own data now, not the job's answer.
        const over = await json('/v1/memory', {
            method: 'POST', headers: auth(a.token),
            body: JSON.stringify({ key: 'aijob.read.result', value: 'the owner wrote this later', visibility: 'private' }),
        });
        assert(over.status === 200 || over.status === 201, `overwrite ${over.status}`);
        const gone = await peek(readJobId);
        assert(gone.body.data.ok === false && gone.body.data.code === 'AI_JOB_RESULT_GONE',
            `after the key was written again: ${JSON.stringify(gone.body.data)}`);
    });

    // ── 6. A callback that throws fails the job ──
    await installExtension(a, 'aijobboom', 'boom', SCRIPT_THROW);
    await test('6. A job whose callback throws ends FAILED, never done', async () => {
        const r = await startJob(a, {
            prompt: 'this one breaks afterwards', result_key: 'aijob.boom.result',
            on_done: { extension: 'aijobboom', action: 'boom' },
        });
        assert(r.status === 202, `start ${r.status}`);
        const end = await waitForState(a, r.body.data.job_id, ['done', 'failed']);
        // Green and wrong is the worst available outcome. The answer IS written — the model was
        // paid and its bytes are real — and the job still says it did not finish, because the thing
        // that was supposed to happen next did not.
        assert(end.state === 'failed', `expected failed, got ${end.state}`);
        assert(end.error?.code === 'AI_JOB_CALLBACK_FAILED', `code ${end.error?.code}`);
        assert(end.chain_stopped === undefined, 'a thrown action is not a chain refusal, so chain_stopped stays unset');
        const wrote = await readMemory(a, 'aijob.boom.result');
        assert(wrote.status === 200, 'the answer was still written before the callback ran');
    });

    // ── 5. A chain that goes one step too deep ──
    await installExtension(a, 'aijobchain', 'next', SCRIPT_CHAIN);
    await test('5. A chain refused for depth fails the parent and records chain_stopped', async () => {
        const r = await startJob(a, {
            prompt: 'the first link', result_key: 'aijob.chain.first',
            on_done: { extension: 'aijobchain', action: 'next' },
        });
        assert(r.status === 202, `start ${r.status}`);
        // The first callback starts link 1 at depth 1, inside the limit, so the first job is done.
        const first = await waitForState(a, r.body.data.job_id, ['done', 'failed']);
        assert(first.state === 'done', `the first job continued within the limit: ${first.state}`);
        const attempt1 = await json('/v1/memory/ext:aijobchain/chain.attempt1');
        assert(attempt1.status === 200 && attempt1.body.data.value.ok === true, `link 1 started: ${JSON.stringify(attempt1.body?.data?.value)}`);
        // Link 1's callback tries depth 2, past the limit, so link 1 is the job that fails.
        const end = await waitForState(a, attempt1.body.data.value.job_id, ['done', 'failed']);
        assert(end.state === 'failed', `expected failed, got ${end.state}`);
        assert(end.chain_stopped === 'chain_too_deep', `chain_stopped ${end.chain_stopped}`);
        // The extension was handed a decision rather than a throw, so it could have degraded.
        const attempt = await json('/v1/memory/ext:aijobchain/chain.attempt2');
        assert(attempt.status === 200, `the extension recorded what it was told: ${attempt.status}`);
        assert(attempt.body.data.value.ok === false, 'ctx.ai.start answered with a decision, not a throw');
        assert(attempt.body.data.value.code === 'AI_JOB_CHAIN_TOO_DEEP', `code ${attempt.body.data.value.code}`);
        const next = await readMemory(a, 'aijob.chain.link2');
        assert(next.status === 404, 'and no job at depth 2 ran');
    });

    // ── 8. The callback's extension changes owner between enqueue and fire ──
    await test('8. A callback whose extension changed owner between enqueue and fire is refused at fire', async () => {
        holding = true;
        const r = await startJob(a, {
            prompt: 'the owner will change under this one', result_key: 'aijob.swap.result',
            on_done: { extension: 'aijobmark', action: 'mark' },
        });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        await sleep(600);
        assert(held.length >= 1, 'the job is held in the provider call');

        // installedBy is decided at install, so a delete-and-reinstall by somebody else outlives the
        // enqueue check. This is why there are two.
        const del = await json('/v1/extensions/aijobmark', { method: 'DELETE', headers: auth(a.token) });
        assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
        await installExtension(b, 'aijobmark', 'mark', SCRIPT_MARK);

        releaseHeld();
        const end = await waitForState(a, r.body.data.job_id, ['done', 'failed']);
        assert(end.state === 'failed', `expected failed, got ${end.state}`);
        assert(end.error?.code === 'AI_JOB_CALLBACK_FAILED', `code ${end.error?.code}`);
        assert(/another owner/i.test(end.error?.message ?? ''), `the refusal names the reason: ${end.error?.message}`);
    });

    // ── 15. Restart reconciliation ──
    await test('15. A job left running by a dead process becomes failed: node_restarted', async () => {
        holding = true;
        const r = await startJob(a, { prompt: 'this one outlives its process', result_key: 'aijob.restart.result' });
        assert(r.status === 202, `start ${r.status}`);
        const id = r.body.data.job_id;
        await waitForState(a, id, ['running'], 10_000);
        // 'running' is read from the live map, which the service sets one await before it writes the
        // record. Killed in between, the stored record still says queued and the restarted node
        // rightly runs it again to done. The provider call comes after the write, so its arrival at
        // the stub is the proof that the stored record says running.
        const began = Date.now();
        while (held.length === 0) {
            assert(Date.now() - began < 15_000, 'the completion never reached the stub');
            await sleep(50);
        }

        await stopServer(server, true);          // SIGKILL: no graceful anything, like a real crash
        releaseHeld();
        server = await startServer();

        const after = await waitForState(a, id, ['failed', 'done', 'cancelled'], 20_000);
        assert(after.state === 'failed', `expected failed, got ${after.state}`);
        assert(after.error?.code === 'node_restarted', `code ${after.error?.code}`);
    });

    await installExtension(a, 'aijobslow', 'slow', SCRIPT_SLOW);
    await test('15b. A restart during on_done keeps the answer readable with ctx.ai.result', async () => {
        const r = await startJob(a, {
            prompt: 'answered, then cut off in the callback', result_key: 'aijob.slow.result', result_visibility: 'private',
            on_done: { extension: 'aijobslow', action: 'slow' },
        });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const id = r.body.data.job_id;
        // The callback's fetch reaching the stub is the proof the answer is written and on_done runs.
        const began = Date.now();
        while (callbackHeld.length === 0) {
            assert(Date.now() - began < 15_000, 'the on_done action never reached the stub');
            await sleep(50);
        }

        await stopServer(server, true);          // SIGKILL in the middle of the callback
        while (callbackHeld.length) { try { callbackHeld.shift()!.end('{}'); } catch { /* socket gone */ } }
        server = await startServer();

        const after = await waitForState(a, id, ['failed', 'done', 'cancelled'], 20_000);
        assert(after.state === 'failed' && after.error?.code === 'node_restarted', `end ${after.state} ${after.error?.code}`);
        assert(!/lost/.test(after.error?.message ?? ''), `the message must not say the answer was lost: ${after.error?.message}`);
        const peek = await json('/v1/ext/aijobslow/slow', {
            method: 'POST', headers: auth(a.token), body: JSON.stringify({ peek: id }),
        });
        assert(peek.status === 200, `peek ${peek.status}: ${JSON.stringify(peek.body?.error)}`);
        assert(peek.body.data.ok === true && peek.body.data.value === STUB_CONTENT,
            `ctx.ai.result after the restart: ${JSON.stringify(peek.body.data)}`);
    });


    // ── 16. The two AI doors admit the same principals ──
    // The money is the same money — the owner's own provider key, their daily budget, their per-app
    // quota — so whoever gets through one door has to get through the other. They have already
    // disagreed twice, once in each direction: these routes stated `ai:use` as requireScope
    // middleware, which asks scopeIsCovered and honours the DOMAIN wildcard, while
    // assertAiUseAllowed restated the test by hand as `includes('ai:use') || includes('*')` and did
    // not. First the job routes were moved onto the shared gate; then the gate itself was fixed to
    // ASK rather than restate (4fabbefcd), which is what made `ai:*` open both.
    //
    // These three cases compare THE GATE'S VERDICT and never the raw status. One door is
    // synchronous and answers about the work; the other answers 202 and fails the job later, so
    // "same status" was only ever true while the shared answer was a refusal. What must match is
    // admitted-or-refused, on the same principal, and that stays true whichever way the answer is
    // later decided to go: a change to either gate alone turns one of these red.
    const gateRefused = (r: { status: number; body: any }): boolean =>
        r.status === 403 && r.body?.error?.code === 'FORBIDDEN';

    /** The same request at both doors, as one principal. */
    async function probeBothDoors(token: string, label: string) {
        const complete = await json('/v1/ai/complete', {
            method: 'POST', headers: auth(token),
            body: JSON.stringify({ prompt: `${label} probe`, app_id: 'e2e-ai-jobs' }),
        });
        const jobs = await json('/v1/ai/jobs', {
            method: 'POST', headers: auth(token),
            body: JSON.stringify({ prompt: `${label} probe`, result_key: `aijob.${label}` }),
        });
        assert(gateRefused(jobs) === gateRefused(complete),
            `the two gates disagree about ${label}: /v1/ai/complete ${complete.status} `
            + `${complete.body?.error?.code ?? ''}, /v1/ai/jobs ${jobs.status} ${jobs.body?.error?.code ?? ''}`);
        return { complete, jobs };
    }

    await test('16. An `ai:*` agent is admitted by both /v1/ai/complete and POST /v1/ai/jobs', async () => {
        const token = await connectAgent(a, `aijobwild${Date.now()}`, ['ai:*']);
        const { complete, jobs } = await probeBothDoors(token, 'wildcard');
        // The domain wildcard is a grant of the whole AI area, and both doors honour it now. An
        // owner who granted `ai:*` and got an agent that could start a job but not run a completion
        // was being told to grant the permission they had just granted.
        assert(!gateRefused(complete), `the gate must admit ai:*, got ${complete.status} ${JSON.stringify(complete.body?.error)}`);
        assert(jobs.status === 202, `and the job door starts it, got ${jobs.status}: ${JSON.stringify(jobs.body?.error)}`);
    });

    // The other half, so a fix cannot be "refuse everybody". An agent holding the exact word must
    // still get IN at both, and then meet the SAME PAYER behind them. Until 2026-09-20 that payer was
    // the agent itself (resolveIdentity), so an agent with no provider settings of its own was
    // refused for the KEY at both doors, and this case asserted that refusal. The payer is the human
    // now (services/agent/ai-keys.ts aiPayerOf): the agent runs on its OWNER's settings, which this
    // suite aims at the stub, so both doors do the work. The synchronous door says so in its
    // response and the asynchronous one says so on the job. A door that still paid from the agent's
    // own namespace would answer NO_API_KEY here, which is what turns this red.
    await test('16b. An agent holding the exact `ai:use` gets IN at both, and its owner pays behind both', async () => {
        const token = await connectAgent(a, `aijobexact${Date.now()}`, ['ai:use']);
        const { complete, jobs } = await probeBothDoors(token, 'exact');
        assert(!gateRefused(complete), `the gate must admit an exact ai:use agent, got ${complete.status}`);
        assert(complete.status === 200, `the owner's settings pay for the agent's call, got ${complete.status}: ${JSON.stringify(complete.body?.error)}`);
        assert(jobs.status === 202, `the gate must admit it here too, got ${jobs.status}: ${JSON.stringify(jobs.body?.error)}`);

        let end = await json(`/v1/ai/jobs/${jobs.body.data.job_id}`, { headers: auth(token) });
        assert(end.status === 200, `the agent can read its own job: ${end.status}`);
        for (let i = 0; i < 100 && end.body.data.state !== 'done' && end.body.data.state !== 'failed'; i++) {
            await sleep(120);
            end = await json(`/v1/ai/jobs/${jobs.body.data.job_id}`, { headers: auth(token) });
        }
        assert(end.body.data.state === 'done', `the job ends done, paid the same way, got ${end.body.data.state}: ${JSON.stringify(end.body.data.error)}`);
    });

    // The negative point, and the one that makes the pair above load-bearing: without it, "both
    // gates agree" would still hold if somebody opened both to everybody.
    await test('16c. An agent holding neither word is refused by both, and starts nothing', async () => {
        const token = await connectAgent(a, `aijobnone${Date.now()}`, ['memory:read']);
        const { complete, jobs } = await probeBothDoors(token, 'unscoped');
        assert(gateRefused(complete), `/v1/ai/complete must refuse it: ${complete.status} ${JSON.stringify(complete.body?.error)}`);
        assert(gateRefused(jobs), `/v1/ai/jobs must refuse it: ${jobs.status} ${JSON.stringify(jobs.body?.error)}`);
        const wrote = await readMemory(a, 'aijob.unscoped');
        assert(wrote.status === 404, 'a refused start writes nothing');
    });

    // ── 17. op: image and transcribe (System 2 plan, V5) ──
    // A fourth owner aimed at the shared fake provider, which answers /images/generations and
    // /audio/transcriptions; the owners above stay on this suite's own stub. Its models are the
    // owner's own settings, so the jobs name none.
    const fake: FakeAiProvider = await startFakeAiProvider(0);
    const c = await setupOwner('c');
    const aimed = await json('/v1/memory', {
        method: 'POST', headers: auth(c.token),
        body: JSON.stringify({
            key: 'openrouter.settings', visibility: 'private',
            value: {
                provider: 'custom', baseUrl: fake.baseUrl, model: STUB_MODEL,
                imageModel: 'stub/ai-jobs-image', sttModel: 'stub/ai-jobs-stt', daily_budget_usd: 50,
            },
        }),
    });
    assert(aimed.status === 201, `settings for c: ${aimed.status}: ${JSON.stringify(aimed.body?.error)}`);

    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4]);
    const AUDIO_KEY = 'aijob-v5/council.webm';
    const AUDIO = Buffer.from('RIFF-ai-jobs-v5-audio-bytes');
    const TRANSCRIPT = 'The harbour extension was approved seven to two.';

    await test('17a. An image job lands { storage_key, url, mime_type, model } and the picture loads at the url', async () => {
        fake.queue('images', imageJson({ b64: PNG.toString('base64'), cost: 0.04 }));
        const r = await startJob(c, { op: 'image', prompt: 'A harbour at dawn.', size: '1024x1024', result_key: 'aijob.v5.image' });
        assert(r.status === 202, `expected 202, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const done = await waitForState(c, r.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        assert(done.op === 'image', `op on the record: ${done.op}`);
        assert(done.cost_usd === 0.04, `cost carried onto the job: ${done.cost_usd}`);
        const sent = fake.lastRequest('images')!.json as Record<string, unknown>;
        assert(String(sent.prompt).includes('A harbour at dawn.'), `the prompt reached the provider: ${JSON.stringify(sent.prompt)}`);
        assert(sent.size === '1024x1024', `the size reached the provider: ${sent.size}`);
        const rec = await readMemory(c, 'aijob.v5.image');
        assert(rec.status === 200, `result_key read ${rec.status}`);
        const v = rec.body.data.value;
        assert(typeof v.storage_key === 'string' && v.storage_key.length > 0, `storage_key: ${JSON.stringify(v)}`);
        assert(v.mime_type === 'image/png', `mime_type ${v.mime_type}`);
        assert(typeof v.model === 'string' && v.model.length > 0, `model ${v.model}`);
        assert(typeof v.url === 'string' && v.url.startsWith('/v1/storage/'), `a private picture loads through the owner route: ${v.url}`);
        const stored = await fetch(`${BASE}${v.url}`, { headers: auth(c.token) });
        assert(stored.status === 200, `the picture is readable at the url, got ${stored.status}`);
        const bytes = Buffer.from(await stored.arrayBuffer());
        assert(bytes.equals(PNG), `the stored bytes are the provider's picture (${bytes.length} bytes)`);
    });

    await test('17b. A transcribe job reads audio_key from the caller\'s storage and lands the transcript', async () => {
        const up = await json('/v1/storage', {
            method: 'POST', headers: auth(c.token),
            body: JSON.stringify({ key: AUDIO_KEY, mime_type: 'audio/webm', visibility: 'private', data: AUDIO.toString('base64') }),
        });
        assert(up.status === 201, `upload ${up.status}: ${JSON.stringify(up.body?.error)}`);
        fake.queue('transcriptions', transcriptionJson({ text: TRANSCRIPT, language: 'en', usage: { seconds: 12.5, cost: 0.0009 } }));
        const r = await startJob(c, { op: 'transcribe', audio_key: AUDIO_KEY, language: 'en', result_key: 'aijob.v5.transcript' });
        assert(r.status === 202, `expected 202, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const done = await waitForState(c, r.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        assert(done.op === 'transcribe' && done.audio_key === AUDIO_KEY, `op and audio_key on the record: ${done.op} ${done.audio_key}`);
        const form = fake.lastRequest('transcriptions')!;
        assert(form.bytes.includes(AUDIO), 'the stored audio bytes are what the provider received');
        assert(/name="language"\r\n\r\nen/.test(form.body), 'the language hint reached the provider');
        const rec = await readMemory(c, 'aijob.v5.transcript');
        assert(rec.status === 200, `result_key read ${rec.status}`);
        assert(rec.body.data.value === TRANSCRIPT, `the transcript: ${JSON.stringify(rec.body.data.value)}`);
    });

    await test('17c. With json, a transcribe job lands { text, language, seconds, model }', async () => {
        fake.queue('transcriptions', transcriptionJson({ text: TRANSCRIPT, language: 'en', usage: { seconds: 12.5, cost: 0.0009 } }));
        const r = await startJob(c, { op: 'transcribe', audio_key: AUDIO_KEY, json: true, result_key: 'aijob.v5.transcript.json' });
        assert(r.status === 202, `expected 202, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const done = await waitForState(c, r.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        const v = (await readMemory(c, 'aijob.v5.transcript.json')).body.data.value;
        assert(v.text === TRANSCRIPT && v.language === 'en' && v.seconds === 12.5 && typeof v.model === 'string',
            `the record: ${JSON.stringify(v)}`);
    });

    await test('17d. A transcription with no audio_key, or with a file that is not there, is refused and nothing is written', async () => {
        const jobsBefore = (await listJobs(c, '?state=all')).body.data.count;
        const heardBefore = fake.requestsFor('transcriptions').length;
        const none = await startJob(c, { op: 'transcribe', result_key: 'aijob.v5.none' });
        assert(none.status === 400, `no audio_key: expected 400, got ${none.status}: ${JSON.stringify(none.body?.error)}`);
        assert(none.body.error.code === 'INVALID_BODY', `code ${none.body.error.code}`);
        const missing = await startJob(c, { op: 'transcribe', audio_key: 'aijob-v5/not-there.webm', result_key: 'aijob.v5.none' });
        assert(missing.status === 404, `missing file: expected 404, got ${missing.status}: ${JSON.stringify(missing.body?.error)}`);
        assert(missing.body.error.code === 'NOT_FOUND', `code ${missing.body.error.code}`);
        // Another owner's file is the same answer: the key is looked up in the caller's storage only.
        const foreign = await startJob(a, { op: 'transcribe', audio_key: AUDIO_KEY, result_key: 'aijob.v5.none' });
        assert(foreign.status === 404, `another owner's file: expected 404, got ${foreign.status}`);
        const jobsAfter = (await listJobs(c, '?state=all')).body.data.count;
        assert(jobsAfter === jobsBefore, `no job was written: ${jobsBefore} -> ${jobsAfter}`);
        assert((await readMemory(c, 'aijob.v5.none')).status === 404, 'no result was written');
        assert(fake.requestsFor('transcriptions').length === heardBefore, 'the provider heard nothing');
    });

    await test('17e. json on an image, and an unknown op, are refused 400 before anything is written', async () => {
        const heardBefore = fake.requestsFor('images').length;
        const json1 = await startJob(c, { op: 'image', prompt: 'x', json: true, result_key: 'aijob.v5.bad' });
        assert(json1.status === 400 && json1.body.error.code === 'INVALID_BODY', `json on an image: ${json1.status} ${json1.body?.error?.code}`);
        const unknown = await startJob(c, { op: 'video', prompt: 'x', result_key: 'aijob.v5.bad' });
        assert(unknown.status === 400 && unknown.body.error.code === 'INVALID_BODY', `unknown op: ${unknown.status} ${unknown.body?.error?.code}`);
        assert((await readMemory(c, 'aijob.v5.bad')).status === 404, 'no result was written');
        assert(fake.requestsFor('images').length === heardBefore, 'the provider heard nothing');
    });

    await test('17f. A11: a job the provider refuses keeps the refusal\'s status and details, so a reader can tell it repeats', async () => {
        fake.queue('transcriptions', providerStatus(415, '{"error":{"message":"Unsupported audio format."}}'));
        const r = await startJob(c, { op: 'transcribe', audio_key: AUDIO_KEY, result_key: 'aijob.v5.refused' });
        assert(r.status === 202, `expected 202, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const end = await waitForState(c, r.body.data.job_id, ['done', 'failed']);
        assert(end.state === 'failed' && end.error?.code === 'PROVIDER_REJECTED' && end.error?.status === 422, `error: ${JSON.stringify(end.error)}`);
        assert(end.error.details?.provider_status === 415 && /Unsupported audio format/.test(end.error.details?.provider_message ?? ''),
            `details: ${JSON.stringify(end.error.details)}`);
    });

    // ── 18. An agent sees and stops only the jobs it started ──
    // The MCP tools look the OWNER's namespace up, because that is where a job started over MCP
    // lands, so the lookup key says nothing about who may read it. A live job record carries the
    // prompt and the system prompt. Until 2026-10-20 a second agent holding only ai:use read its
    // owner's and its siblings' prompts over MCP and cancelled their running jobs, while the REST
    // routes answered 404 for the same ids (secaudit 2026-10, jobs-keyed-by-owner-ghii).
    const d = await setupOwner('d');
    await pointAtStub(d);
    const agentA = await makeAgent(BASE, d, ['ai:use'], 'aijobviewa');
    const agentB = await makeAgent(BASE, d, ['ai:use'], 'aijobviewb');
    const agentO = await makeAgent(BASE, d, ['ai:use', 'memory:read-as-owner'], 'aijobviewo');
    const sA = await openSession(BASE, agentA.token, 'aijob-sibling');
    const sB = await openSession(BASE, agentB.token, 'aijob-other');
    const sO = await openSession(BASE, agentO.token, 'aijob-as-owner');

    const SIBLING_PROMPT = 'AIJOB SIBLING SECRET PROMPT';
    const OWNER_PROMPT = 'AIJOB OWNER SECRET PROMPT';
    let siblingJobId = '';
    let ownerJobId = '';

    await test('18a. Setup: agent A\'s MCP job runs and the owner\'s own job queues behind it', async () => {
        holding = true;
        const started = await callTool(sA, 'aimeat_ai_job_start', {
            prompt: SIBLING_PROMPT, system_prompt: 'sibling system prompt', result_key: 'aijob.viewer.sibling',
        });
        assert(!started.isError, `agent A start: ${started.text}`);
        siblingJobId = started.data.job_id;
        assert(typeof siblingJobId === 'string' && siblingJobId.length > 0, `job id: ${started.text}`);
        // It has to be LIVE for the rest of the case to mean anything: the live record is the one
        // that carries the prompt.
        const began = Date.now();
        for (;;) {
            const mine = await callTool(sA, 'aimeat_ai_job_get', { job_id: siblingJobId });
            if (!mine.isError && mine.data.state === 'running') break;
            if (Date.now() - began > 20_000) throw new Error(`agent A's job never ran: ${mine.text}`);
            await sleep(150);
        }
        const own = await startJob(d, { prompt: OWNER_PROMPT, system_prompt: 'owner system prompt', result_key: 'aijob.viewer.owner' });
        assert(own.status === 202, `the owner's start ${own.status}: ${JSON.stringify(own.body?.error)}`);
        ownerJobId = own.body.data.job_id;
    });

    await test('18b. aimeat_ai_job_list shows agent B neither the owner\'s job nor its sibling\'s', async () => {
        const all = await callTool(sB, 'aimeat_ai_job_list', { state: 'all' });
        assert(all.offered, `the tool was not offered: ${all.text}`);
        assert(!all.isError, `list: ${all.text}`);
        const ids = (all.data.jobs ?? []).map((j: any) => j.id);
        assert(!ids.includes(ownerJobId), `the owner's job is listed: ${JSON.stringify(ids)}`);
        assert(!ids.includes(siblingJobId), `the sibling's job is listed: ${JSON.stringify(ids)}`);
        assert(all.data.count === 0, `count ${all.data.count}: ${all.text.slice(0, 200)}`);
    });

    await test('18c. aimeat_ai_job_get answers "No such job." for both, and no prompt leaves the node', async () => {
        for (const [whose, id] of [['the owner\'s', ownerJobId], ['the sibling\'s', siblingJobId]] as const) {
            const r = await callTool(sB, 'aimeat_ai_job_get', { job_id: id });
            assert(r.offered, `${whose} job: the tool was not offered: ${r.text}`);
            assert(r.isError, `${whose} job was readable: ${r.text.slice(0, 200)}`);
            assert(r.text.includes('No such job'), `${whose} job: ${r.text.slice(0, 200)}`);
            assert(!r.text.includes('SECRET PROMPT'), `${whose} job gave up its prompt: ${r.text.slice(0, 200)}`);
        }
    });

    await test('18d. aimeat_ai_job_cancel is refused before anything is aborted, and the jobs are untouched', async () => {
        const stop = await callTool(sB, 'aimeat_ai_job_cancel', { job_id: siblingJobId });
        assert(stop.offered, `the tool was not offered: ${stop.text}`);
        assert(stop.isError, `the sibling's running job was cancelled: ${stop.text.slice(0, 200)}`);
        assert(/NOT_FOUND/.test(stop.text), `code: ${stop.text.slice(0, 200)}`);
        const still = await callTool(sA, 'aimeat_ai_job_get', { job_id: siblingJobId });
        assert(!still.isError && still.data.state === 'running', `the sibling's job after the cancel: ${still.text.slice(0, 200)}`);
        const stopOwner = await callTool(sB, 'aimeat_ai_job_cancel', { job_id: ownerJobId });
        assert(stopOwner.isError, `the owner's job was cancelled: ${stopOwner.text.slice(0, 200)}`);
        const ownerStill = await getJob(d, ownerJobId);
        assert(ownerStill.status === 200 && ownerStill.body.data.state === 'queued',
            `the owner's job after the cancel: ${ownerStill.status} ${ownerStill.body?.data?.state}`);
    });

    await test('18e. The agent that STARTED the job still reads it and lists it, and sees nothing else', async () => {
        const mine = await callTool(sA, 'aimeat_ai_job_get', { job_id: siblingJobId });
        assert(!mine.isError && mine.data.id === siblingJobId, `agent A's own job: ${mine.text.slice(0, 200)}`);
        assert(mine.data.prompt === SIBLING_PROMPT, `agent A reads its own prompt: ${JSON.stringify(mine.data.prompt)}`);
        const list = await callTool(sA, 'aimeat_ai_job_list', { state: 'all' });
        const ids = (list.data.jobs ?? []).map((j: any) => j.id);
        assert(ids.includes(siblingJobId), `agent A's own job is listed: ${JSON.stringify(ids)}`);
        assert(!ids.includes(ownerJobId), `agent A must not see the owner's job: ${JSON.stringify(ids)}`);
    });

    await test('18f. memory:read-as-owner over MCP, and the owner over REST, still see both jobs', async () => {
        const list = await callTool(sO, 'aimeat_ai_job_list', { state: 'all' });
        assert(list.offered && !list.isError, `list: ${list.text.slice(0, 200)}`);
        const ids = (list.data.jobs ?? []).map((j: any) => j.id);
        assert(ids.includes(ownerJobId) && ids.includes(siblingJobId), `read-as-owner sees both: ${JSON.stringify(ids)}`);
        const read = await callTool(sO, 'aimeat_ai_job_get', { job_id: ownerJobId });
        assert(!read.isError && read.data.id === ownerJobId, `read-as-owner get: ${read.text.slice(0, 200)}`);
        assert(read.data.prompt === OWNER_PROMPT, `read-as-owner reads the prompt: ${JSON.stringify(read.data.prompt)}`);
        const viaRest = await getJob(d, siblingJobId);
        assert(viaRest.status === 200 && viaRest.body.data.id === siblingJobId,
            `the owner over REST reads its agent's job: ${viaRest.status}`);
        const restIds = (await listJobs(d, '?state=all')).body.data.jobs.map((j: any) => j.id);
        assert(restIds.includes(ownerJobId) && restIds.includes(siblingJobId),
            `the owner's REST list: ${JSON.stringify(restIds)}`);
    });

    releaseHeld();
    await test('18g. drain: the viewer case\'s jobs finish once the provider answers', async () => {
        const began = Date.now();
        for (;;) {
            const live = (await listJobs(d, '?state=live')).body.data.count;
            if (live === 0) return;
            if (Date.now() - began > 30_000) throw new Error(`${live} jobs still live`);
            releaseHeld();
            await sleep(200);
        }
    });

    // ── 19. A public answer is asked about like any other memory write ──
    // The answer used to be stored with a raw storage write at whatever visibility the caller asked,
    // so an agent the publish gate holds to its owner's approval made its job's answer public at
    // once, readable by anyone, with no request filed (secaudit 2026-10, v50). It goes through the
    // shared memory write now, as the agent that started the job. 19d runs here, on the node's
    // default setting (no publish gate); 19a-19c run at the end of the suite, on the same node
    // started again with AIMEAT_PUBLISH_GATE=agents.
    releaseHeld();
    const e = await setupOwner('e');
    await pointAtStub(e);
    const gated = await makeAgent(BASE, e, ['ai:use', 'memory:read', 'memory:write'], 'aijobgated');
    const gatedAsOwner: Owner = { name: e.name, gaii: gated.gaii, token: gated.token };
    const anonRead = (ns: string, key: string) => json(`/v1/memory/${encodeURIComponent(ns)}/${encodeURIComponent(key)}`);
    const publishRequestFor = async (ns: string, key: string) => {
        const list = await json('/v1/publish-requests', { headers: auth(e.token) });
        assert(list.status === 200, `publish requests ${list.status}: ${JSON.stringify(list.body?.error)}`);
        return (list.body.data.requests ?? []).find((r: any) => r.kind === 'memory' && r.target?.key === key && r.target?.namespace === ns);
    };

    await test('19d. Default node (no publish gate): the same agent\'s public answer is public at once, as it always was', async () => {
        const r = await startJob(gatedAsOwner, { prompt: 'Say hello.', result_key: 'aijob.nogate.rest', result_visibility: 'public' });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const done = await waitForState(gatedAsOwner, r.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done' && done.result_visibility === 'public', `job: ${done.state} ${done.result_visibility} ${JSON.stringify(done.error)}`);
        const anon = await anonRead(gated.gaii, 'aijob.nogate.rest');
        assert(anon.status === 200 && anon.body.data.value === STUB_CONTENT, `anonymous read ${anon.status}`);
        assert(!(await publishRequestFor(gated.gaii, 'aijob.nogate.rest')), 'a request was filed on a node without the gate');
    });

    // ── 19e-19i. A public image job's PICTURE meets the same gate as its record ──
    // The record waited for the owner while the picture file was stored public at once, so anyone
    // holding its address read it before the owner approved anything (secaudit 2026-10, ai-image
    // public picture past the publish gate). Agents of owner c, whose provider makes pictures.
    const imgAgent = await makeAgent(BASE, c, ['ai:use', 'memory:read', 'memory:write'], 'aijobimg');
    const imgPublisher = await makeAgent(BASE, c, ['ai:use', 'memory:read', 'memory:write', 'publish:public'], 'aijobimgpub');
    const imgAgentAsOwner: Owner = { name: c.name, gaii: imgAgent.gaii, token: imgAgent.token };
    const imgPublisherAsOwner: Owner = { name: c.name, gaii: imgPublisher.gaii, token: imgPublisher.token };
    /** The picture as a stranger reads it: 200 only once it is public. */
    const anonPicture = (url: string) => fetch(`${BASE}${url}`);
    const cRequests = async (): Promise<any[]> => {
        const list = await json('/v1/publish-requests', { headers: auth(c.token) });
        assert(list.status === 200, `publish requests ${list.status}: ${JSON.stringify(list.body?.error)}`);
        return list.body.data.requests ?? [];
    };
    const fileRequestFor = async (key: string) => (await cRequests()).find((r: any) => r.kind === 'file' && r.target?.key === key && r.target?.owner === c.gaii);
    const imageJob = async (who: Owner, resultKey: string) => {
        fake.queue('images', imageJson({ b64: PNG.toString('base64'), cost: 0.04 }));
        const r = await startJob(who, { op: 'image', prompt: 'A harbour at dawn.', result_key: resultKey, result_visibility: 'public' });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const done = await waitForState(who, r.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        const rec = await readMemory(who, resultKey);
        assert(rec.status === 200, `result read ${rec.status}`);
        return { done, rec: rec.body.data };
    };

    await test('19e. Default node (no publish gate): an agent\'s public image job stores a public picture at once, readable at its url', async () => {
        const { done, rec } = await imageJob(imgAgentAsOwner, 'aijob.nogate.image');
        assert(done.result_visibility === 'public', `the record: ${done.result_visibility}`);
        const v = rec.value;
        assert(typeof v.url === 'string' && v.url.startsWith('/v1/pub/'), `a public picture's url: ${v.url}`);
        const anon = await anonPicture(v.url);
        assert(anon.status === 200 && Buffer.from(await anon.arrayBuffer()).equals(PNG), `anonymous read of the picture ${anon.status}`);
        assert(!(await fileRequestFor(v.storage_key)), 'a request was filed on a node without the gate');
    });

    /** Run at the end, on the node started again with the publish gate on (see the call below case 24). */
    const gatedPart = async (): Promise<void> => {
    await test('19a. REST: an agent without publish:public asking for a public answer gets it private, with a request for the owner', async () => {
        const r = await startJob(gatedAsOwner, { prompt: 'Say hello.', result_key: 'aijob.gate.rest', result_visibility: 'public' });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const done = await waitForState(gatedAsOwner, r.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        assert(done.result_visibility === 'private', `the job says what was stored: ${done.result_visibility}`);
        const anon = await anonRead(gated.gaii, 'aijob.gate.rest');
        assert(anon.status === 404 && anon.body?.error?.code === 'NOT_FOUND', `anyone reads the answer: ${anon.status} ${JSON.stringify(anon.body?.data?.visibility)}`);
        const own = await readMemory(gatedAsOwner, 'aijob.gate.rest');
        assert(own.status === 200 && own.body.data.visibility === 'private' && own.body.data.value === STUB_CONTENT,
            `the agent's own read: ${own.status} ${own.body?.data?.visibility}`);
        // The completion's observed provenance record is carried onto the answer, not re-minted.
        assert(!!done.provenance_id && own.body.data.ai_provenance_id === done.provenance_id,
            `provenance: job ${done.provenance_id}, record ${own.body.data.ai_provenance_id}`);
        assert(await publishRequestFor(gated.gaii, 'aijob.gate.rest'), 'no publish request was filed for the answer');
    });

    await test('19b. MCP: the same agent\'s aimeat_ai_job_start lands the answer private in the owner\'s namespace, with a request', async () => {
        const s = await openSession(BASE, gated.token, 'aijob-gated');
        const started = await callTool(s, 'aimeat_ai_job_start', { prompt: 'Say hello.', result_key: 'aijob.gate.mcp', result_visibility: 'public' });
        assert(!started.isError, `start: ${started.text}`);
        const done = await waitForState(e, started.data.job_id, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        assert(done.result_visibility === 'private', `the job says what was stored: ${done.result_visibility}`);
        const anon = await anonRead(e.gaii, 'aijob.gate.mcp');
        assert(anon.status === 404 && anon.body?.error?.code === 'NOT_FOUND', `anyone reads the answer: ${anon.status} ${JSON.stringify(anon.body?.data?.visibility)}`);
        const own = await readMemory(e, 'aijob.gate.mcp');
        assert(own.status === 200 && own.body.data.visibility === 'private', `the owner's read: ${own.status} ${own.body?.data?.visibility}`);
        assert(done.result_version === own.body.data.version, `result_version ${done.result_version} names the stored version ${own.body.data.version}`);
        assert(!!done.provenance_id && own.body.data.ai_provenance_id === done.provenance_id,
            `provenance: job ${done.provenance_id}, record ${own.body.data.ai_provenance_id}`);
        assert(await publishRequestFor(e.gaii, 'aijob.gate.mcp'), 'no publish request was filed for the answer');
    });

    await test('19c. Control: the owner in person still writes a public answer at once, and nothing is asked', async () => {
        const r = await startJob(e, { prompt: 'Say hello.', result_key: 'aijob.gate.owner', result_visibility: 'public' });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const done = await waitForState(e, r.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done' && done.result_visibility === 'public', `job: ${done.state} ${done.result_visibility} ${JSON.stringify(done.error)}`);
        const anon = await anonRead(e.gaii, 'aijob.gate.owner');
        assert(anon.status === 200 && anon.body.data.value === STUB_CONTENT, `anonymous read ${anon.status}`);
        const own = await readMemory(e, 'aijob.gate.owner');
        assert(!!done.provenance_id && own.body.data.ai_provenance_id === done.provenance_id,
            `provenance: job ${done.provenance_id}, record ${own.body.data.ai_provenance_id}`);
        assert(!(await publishRequestFor(e.gaii, 'aijob.gate.owner')), 'a request was filed for the owner\'s own public write');
    });

    await test('19f. Gate on: an agent\'s public image job stores the PICTURE private with a file request; approving both makes both public', async () => {
        const { done, rec } = await imageJob(imgAgentAsOwner, 'aijob.gate.image');
        assert(done.result_visibility === 'private', `the record waits too: ${done.result_visibility}`);
        assert(done.cost_usd === 0.04 && !!done.provenance_id, `cost and provenance on the job: ${done.cost_usd} ${done.provenance_id}`);
        const v = rec.value;
        assert(typeof v.storage_key === 'string' && v.mime_type === 'image/png' && typeof v.model === 'string', `the record's fields: ${JSON.stringify(v)}`);
        assert(typeof v.url === 'string' && v.url.startsWith('/v1/pub/'), `the url is the address the approval opens: ${v.url}`);
        const before = await anonPicture(v.url);
        assert(before.status === 404 && (await before.json() as any).error?.code === 'NOT_FOUND', `anyone reads the picture before the owner approved: ${before.status}`);
        const own = await fetch(`${BASE}/v1/storage/${v.storage_key}`, { headers: auth(c.token) });
        assert(own.status === 200 && Buffer.from(await own.arrayBuffer()).equals(PNG), `the owner reads the private picture: ${own.status}`);
        const fileReq = await fileRequestFor(v.storage_key);
        assert(fileReq && fileReq.state === 'awaiting_owner' && fileReq.requested_by?.principal === imgAgent.gaii,
            `a file request by the agent: ${JSON.stringify(fileReq)}`);
        const recReq = (await cRequests()).find((r: any) => r.kind === 'memory' && r.target?.key === 'aijob.gate.image' && r.target?.namespace === imgAgent.gaii);
        assert(recReq, 'the record\'s own request is filed as before');
        const okFile = await json(`/v1/publish-requests/${fileReq.id}/decision`, { method: 'POST', headers: auth(c.token), body: JSON.stringify({ decision: 'approve' }) });
        assert(okFile.status === 200 && okFile.body.data.request.state === 'approved', `approve the picture: ${okFile.status} ${JSON.stringify(okFile.body?.error ?? okFile.body?.data)}`);
        const after = await anonPicture(v.url);
        assert(after.status === 200 && Buffer.from(await after.arrayBuffer()).equals(PNG), `anonymous read after approval: ${after.status}`);
        const okRec = await json(`/v1/publish-requests/${recReq.id}/decision`, { method: 'POST', headers: auth(c.token), body: JSON.stringify({ decision: 'approve' }) });
        assert(okRec.status === 200, `approve the record: ${okRec.status} ${JSON.stringify(okRec.body?.error)}`);
        const anonRec = await anonRead(imgAgent.gaii, 'aijob.gate.image');
        assert(anonRec.status === 200 && anonRec.body.data.value.url === v.url, `the public record points at the public picture: ${anonRec.status}`);
    });

    await test('19g. Gate on: an agent holding publish:public gets a public picture at once, as its upload would be', async () => {
        const { done, rec } = await imageJob(imgPublisherAsOwner, 'aijob.gate.image.pub');
        assert(done.result_visibility === 'public', `the record: ${done.result_visibility}`);
        const anon = await anonPicture(rec.value.url);
        assert(anon.status === 200, `anonymous read of the picture ${anon.status}`);
        assert(!(await fileRequestFor(rec.value.storage_key)), 'a request was filed for an agent holding publish:public');
    });

    await test('19h. Gate on: the owner in person still gets a public picture at once, and nothing is asked', async () => {
        const { done, rec } = await imageJob(c, 'aijob.gate.image.owner');
        assert(done.result_visibility === 'public', `the record: ${done.result_visibility}`);
        const anon = await anonPicture(rec.value.url);
        assert(anon.status === 200 && Buffer.from(await anon.arrayBuffer()).equals(PNG), `anonymous read of the picture ${anon.status}`);
        assert(!(await fileRequestFor(rec.value.storage_key)), 'a request was filed for the owner\'s own picture');
    });

    await test('19i. Gate on: a private image job is unchanged, a private picture and no request', async () => {
        fake.queue('images', imageJson({ b64: PNG.toString('base64'), cost: 0.04 }));
        const r = await startJob(imgAgentAsOwner, { op: 'image', prompt: 'A harbour at dawn.', result_key: 'aijob.gate.image.private' });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const done = await waitForState(imgAgentAsOwner, r.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        const v = (await readMemory(imgAgentAsOwner, 'aijob.gate.image.private')).body.data.value;
        assert(typeof v.url === 'string' && v.url.startsWith('/v1/storage/'), `a private picture loads through the owner route: ${v.url}`);
        assert(!(await fileRequestFor(v.storage_key)), 'a request was filed for a private picture');
    });

    // ── 19j-19m. One press decides the record and its picture (the developer's decision, 2026-10-21) ──
    const notifsFor = async (id: string): Promise<any[]> => {
        const r = await json('/v1/notifications?limit=200', { headers: auth(c.token) });
        assert(r.status === 200, `notifications ${r.status}`);
        return (r.body.data.notifications ?? []).filter((n: any) => (n.actions ?? []).some((a: any) => String(a.endpoint ?? '').includes(`/v1/publish-requests/${id}/decision`)));
    };
    const itemsFor = async (id: string): Promise<any[]> => {
        const r = await json('/v1/open-items', { headers: auth(c.token) });
        assert(r.status === 200, `open items ${r.status}`);
        return (r.body.data.items ?? []).filter((i: any) => i.object?.type === 'publish-request' && i.object?.id === id);
    };
    /** A gated public image job, and its two requests: the record's, and the picture's as its part. */
    const linkedJob = async (resultKey: string) => {
        const { rec } = await imageJob(imgAgentAsOwner, resultKey);
        const v = rec.value;
        const recReq = (await cRequests()).find((r: any) => r.kind === 'memory' && r.target?.key === resultKey && r.target?.namespace === imgAgent.gaii);
        const fileReq = await fileRequestFor(v.storage_key);
        assert(recReq && fileReq, `both requests: record ${!!recReq}, picture ${!!fileReq}`);
        return { v, recReq, fileReq };
    };
    const decide = (id: string, decision: string) =>
        json(`/v1/publish-requests/${id}/decision`, { method: 'POST', headers: auth(c.token), body: JSON.stringify({ decision }) });

    await test('19j. The picture\'s request is a part of the record\'s: one item and one notification name both, the picture has none of its own', async () => {
        const { v, recReq, fileReq } = await linkedJob('aijob.gate.image.linked');
        assert(fileReq.part_of === recReq.id, `part_of: ${fileReq.part_of} (record request ${recReq.id})`);
        assert(Array.isArray(recReq.parts) && recReq.parts.includes(fileReq.id), `parts: ${JSON.stringify(recReq.parts)}`);
        assert(fileReq.expires_at === recReq.expires_at, 'the part waits as long as the record');
        const recNotifs = await notifsFor(recReq.id);
        assert(recNotifs.length === 1, `one notification for the record: ${recNotifs.length}`);
        const n = recNotifs[0];
        assert(n.i18n?.key === 'publish_request_with_part' && n.i18n?.vars?.part === v.storage_key && n.i18n?.vars?.what === 'aijob.gate.image.linked',
            `the notification names the picture: ${JSON.stringify(n.i18n)}`);
        assert(String(n.title).includes(v.storage_key), `the English title names the picture: ${n.title}`);
        assert((await notifsFor(fileReq.id)).length === 0, 'the picture has a notification of its own');
        const recItems = await itemsFor(recReq.id);
        assert(recItems.length === 1 && String(recItems[0].title).includes(v.storage_key), `one item naming the picture: ${JSON.stringify(recItems.map((i: any) => i.title))}`);
        assert((await itemsFor(fileReq.id)).length === 0, 'the picture has a list item of its own');
    });

    await test('19k. Approving the record\'s request alone makes the record AND its picture public', async () => {
        const { v, recReq, fileReq } = await linkedJob('aijob.gate.image.both');
        assert((await anonPicture(v.url)).status !== 200, 'the picture is readable before the approval');
        const ok = await decide(recReq.id, 'approve');
        assert(ok.status === 200 && ok.body.data.request.state === 'approved', `approve: ${ok.status} ${JSON.stringify(ok.body?.error ?? ok.body?.data)}`);
        const anonRec = await anonRead(imgAgent.gaii, 'aijob.gate.image.both');
        assert(anonRec.status === 200, `anonymous read of the record ${anonRec.status}`);
        const pic = await anonPicture(v.url);
        assert(pic.status === 200 && Buffer.from(await pic.arrayBuffer()).equals(PNG), `anonymous read of the picture ${pic.status}`);
        const part = await fileRequestFor(v.storage_key);
        assert(part?.id === fileReq.id && part.state === 'approved', `the picture's request: ${part?.state}`);
    });

    await test('19l. Declining the record\'s request declines its picture too: neither is readable', async () => {
        const { v, recReq } = await linkedJob('aijob.gate.image.none');
        const no = await decide(recReq.id, 'decline');
        assert(no.status === 200 && no.body.data.request.state === 'declined', `decline: ${no.status} ${JSON.stringify(no.body?.error ?? no.body?.data)}`);
        assert((await anonRead(imgAgent.gaii, 'aijob.gate.image.none')).status !== 200, 'the record is readable');
        assert((await anonPicture(v.url)).status !== 200, 'the picture is readable');
        const part = await fileRequestFor(v.storage_key);
        assert(part?.state === 'declined', `the picture's request: ${part?.state}`);
    });

    await test('19m. Approving the picture\'s request alone makes only the picture public; the record still waits', async () => {
        const { v, recReq, fileReq } = await linkedJob('aijob.gate.image.pic');
        const ok = await decide(fileReq.id, 'approve');
        assert(ok.status === 200 && ok.body.data.request.state === 'approved', `approve the picture: ${ok.status} ${JSON.stringify(ok.body?.error)}`);
        assert((await anonPicture(v.url)).status === 200, 'the picture is not readable after its approval');
        assert((await anonRead(imgAgent.gaii, 'aijob.gate.image.pic')).status !== 200, 'the record became readable');
        const rec = (await cRequests()).find((r: any) => r.id === recReq.id);
        assert(rec?.state === 'awaiting_owner', `the record's request: ${rec?.state}`);
        assert((await decide(recReq.id, 'decline')).status === 200, 'the record can still be declined');
        assert((await anonPicture(v.url)).status === 200, 'declining the record took back a picture the owner had approved');
    });
    };

    // ── 20. An organism key is held to the organism namespace rule ──
    // The raw write skipped it, so a non-member's job stored a copy at a workspace key the memory
    // route refuses it with 403, and the workspace read then served that copy (record v66).
    let orgId = '';
    await test('20a. A non-member\'s job naming an organism.* result key is refused 403 at the start, as POST /v1/memory is', async () => {
        const o = await json('/v1/organisms', { method: 'POST', headers: auth(a.token), body: JSON.stringify({ name: `AI jobs ${Date.now()}`, description: 'x', type: 'project', join_policy: 'invite', visibility: 'private' }) });
        assert(o.status === 201, `organism ${o.status}: ${JSON.stringify(o.body?.error)}`);
        orgId = o.body.data.organism.id;
        const key = `organism.${orgId}.shared.aijob`;
        const control = await json('/v1/memory', { method: 'POST', headers: auth(b.token), body: JSON.stringify({ key, value: 'x', visibility: 'private' }) });
        assert(control.status === 403, `the memory route lets the non-member write: ${control.status}`);
        const seenBefore = completionsSeen;
        const r = await startJob(b, { prompt: 'Overwrite the shared record.', result_key: key });
        assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
        assert(/member/i.test(r.body.error.message ?? ''), `message: ${r.body.error.message}`);
        await sleep(300);
        assert(completionsSeen === seenBefore, 'the provider was called for a refused job');
        const stored = await readMemory(b, key);
        assert(stored.status === 403 && stored.body?.error?.code === 'ACCESS_DENIED', `the non-member's copy exists: ${stored.status}`);
    });

    await test('20b. Control: the organism\'s creator lands a job\'s answer at a shared organism key', async () => {
        const key = `organism.${orgId}.shared.aijob.creator`;
        const r = await startJob(a, { prompt: 'Write the shared note.', result_key: key });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const done = await waitForState(a, r.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        const stored = await readMemory(a, key);
        assert(stored.status === 200 && stored.body.data.value === STUB_CONTENT, `the creator's record ${stored.status}`);
    });

    // ── 21. on_done costs ext:invoke ──
    // Binding an extension action as on_done makes it run unattended in the owner's name when the
    // answer lands. Running that action directly needs ext:invoke; through on_done ai:use alone was
    // enough (secaudit 2026-10, v53). ctx.ai.start from an extension (case 5's chain) needs nothing.
    await installExtension(e, 'aijobinvoke', 'mark', SCRIPT_MARK);
    const aiOnly = await makeAgent(BASE, e, ['ai:use'], 'aijobaionly');
    const aiOnlyAsOwner: Owner = { name: e.name, gaii: aiOnly.gaii, token: aiOnly.token };
    const marker = () => json('/v1/memory/ext:aijobinvoke/callback.ran');

    await test('21a. REST: an agent with ai:use and no ext:invoke is refused 403 SCOPE_DENIED for on_done, and the action never runs', async () => {
        const direct = await json('/v1/ext/aijobinvoke/mark', { method: 'POST', headers: auth(aiOnly.token), body: '{}' });
        assert(direct.status === 403, `control: the direct invoke answered ${direct.status}`);
        const r = await startJob(aiOnlyAsOwner, { prompt: 'x', result_key: 'aijob.invoke.rest', on_done: { extension: 'aijobinvoke', action: 'mark' } });
        assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
        assert(r.body.error.code === 'SCOPE_DENIED' && r.body.error.message.includes('ext:invoke'), `error: ${JSON.stringify(r.body.error)}`);
        await sleep(500);
        assert((await marker()).status === 404, 'the action ran');
    });

    await test('21b. MCP: aimeat_ai_job_start with on_done is refused the same way', async () => {
        const s = await openSession(BASE, aiOnly.token, 'aijob-aionly');
        const r = await callTool(s, 'aimeat_ai_job_start', { prompt: 'x', result_key: 'aijob.invoke.mcp', on_done: { extension: 'aijobinvoke', action: 'mark' } });
        assert(r.isError, `the start was accepted: ${r.text.slice(0, 200)}`);
        assert(r.text.includes('SCOPE_DENIED') && r.text.includes('ext:invoke'), `answer: ${r.text.slice(0, 200)}`);
        await sleep(500);
        assert((await marker()).status === 404, 'the action ran');
        // The same agent without on_done still starts a job: only the callback costs the word.
        const plain = await callTool(s, 'aimeat_ai_job_start', { prompt: 'x', result_key: 'aijob.invoke.plain' });
        assert(!plain.isError, `a plain start: ${plain.text.slice(0, 200)}`);
        await waitForState(e, plain.data.job_id, ['done', 'failed']);
    });

    await test('21c. Control: an agent holding ai:use and ext:invoke binds on_done, and the action runs', async () => {
        const both = await makeAgent(BASE, e, ['ai:use', 'ext:invoke'], 'aijobinvoker');
        const r = await startJob({ name: e.name, gaii: both.gaii, token: both.token }, {
            prompt: 'call me back', result_key: 'aijob.invoke.ok', on_done: { extension: 'aijobinvoke', action: 'mark' },
        });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const done = await waitForState({ name: e.name, gaii: both.gaii, token: both.token }, r.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        const mark = await marker();
        assert(mark.status === 200 && mark.body.data.value.job_id === r.body.data.job_id, `the callback's record ${mark.status}`);
    });

    // ── 22. A published app that binds on_done ──
    // An app grant holds what the app's aimeat-scopes asks for, and its owner cannot add a word. An
    // app that declares ext:invoke keeps binding on_done; one that does not is told what its author
    // declares. An app published before the change keeps the word by itself
    // (services/app/on-done-keep-migration.ts, test/unit/app-on-done-keep.test.ts).
    const appCode = "AIMEAT.ai.job.start({ prompt: 'x', result_key: 'k', on_done: { extension: 'aijobinvoke', action: 'mark' } })";
    await test('22a. An app whose aimeat-scopes lacks ext:invoke is refused on_done with words for its author, and the action never runs', async () => {
        await publishApp(e, 'jobnocb.html', 'ai:use', appCode);
        const token = await appGrantToken(e, 'jobnocb.html', 'ai:use');
        const before = (await marker()).body?.data?.value?.job_id;
        const r = await json('/v1/ai/jobs', { method: 'POST', headers: auth(token), body: JSON.stringify({
            prompt: 'x', result_key: 'aijob.app.nocb', on_done: { extension: 'aijobinvoke', action: 'mark' },
        }) });
        assert(r.status === 403 && r.body.error.code === 'SCOPE_DENIED', `expected 403 SCOPE_DENIED, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
        assert(r.body.error.message.includes('aimeat-scopes') && !/ask the owner/i.test(r.body.error.message), `message: ${r.body.error.message}`);
        await sleep(500);
        assert((await marker()).body?.data?.value?.job_id === before, 'the action ran');
        // Without on_done the same app still starts its job.
        const plain = await json('/v1/ai/jobs', { method: 'POST', headers: auth(token), body: JSON.stringify({ prompt: 'x', result_key: 'aijob.app.plain' }) });
        assert(plain.status === 202, `a plain start ${plain.status}: ${JSON.stringify(plain.body?.error)}`);
        await waitForState(e, plain.body.data.job_id, ['done', 'failed']);
    });

    await test('22b. Control: an app that declares ext:invoke binds on_done, and the action runs', async () => {
        await publishApp(e, 'jobcb.html', 'ai:use ext:invoke', appCode);
        const token = await appGrantToken(e, 'jobcb.html', 'ai:use ext:invoke');
        const r = await json('/v1/ai/jobs', { method: 'POST', headers: auth(token), body: JSON.stringify({
            prompt: 'call me back', result_key: 'aijob.app.cb', on_done: { extension: 'aijobinvoke', action: 'mark' },
        }) });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const done = await waitForState(e, r.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        const mark = await marker();
        assert(mark.status === 200 && mark.body.data.value.job_id === r.body.data.job_id, `the callback's record ${mark.status}`);
    });

    // ── 23. An answer starts nothing else ──
    // The answer is written through the shared memory write now, which starts workflow triggers and
    // ecosystem recipes for a person's write. A job's answer never did, and still does not.
    await test('23. A job\'s answer does not start a memory.write workflow trigger; the same key written by the owner does', async () => {
        const s = await json('/v1/workflows/aijob-on-answer', { method: 'PUT', headers: auth(e.token), body: JSON.stringify(gateWorkflow('aijob.trig.*')) });
        assert(s.status === 200, `save ${s.status}: ${JSON.stringify(s.body?.error)}`);
        const r = await startJob(e, { prompt: 'x', result_key: 'aijob.trig.answer' });
        assert(r.status === 202, `start ${r.status}`);
        const done = await waitForState(e, r.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        await sleep(2500);
        assert((await workflowRuns(e, 'aijob-on-answer')).length === 0, 'the answer started a workflow run');
        const w = await json('/v1/memory', { method: 'POST', headers: auth(e.token), body: JSON.stringify({ key: 'aijob.trig.direct', value: 'go', visibility: 'private' }) });
        assert(w.status === 201, `write ${w.status}`);
        const began = Date.now();
        let runs = await workflowRuns(e, 'aijob-on-answer');
        while (runs.length === 0 && Date.now() - began < 5000) { await sleep(200); runs = await workflowRuns(e, 'aijob-on-answer'); }
        assert(runs.length === 1 && runs[0].vars?.event_key === 'aijob.trig.direct', `control: ${JSON.stringify(runs.map((x: any) => x.vars?.event_key))}`);
        for (const run of runs) await json(`/v1/workflows/aijob-on-answer/runs/${run.runId}/cancel`, { method: 'POST', headers: auth(e.token) });
    });

    // ── 24. What the write would refuse is refused before the model is paid ──
    await test('24a. A schema lock that cannot take a text answer refuses the start 422, and the provider hears nothing', async () => {
        const lock = await json(`/v1/memory/${encodeURIComponent('aijob.locked.object')}/schema`, { method: 'PUT', headers: auth(e.token), body: JSON.stringify({ schema: { type: 'object' }, apply_to: 'exact' }) });
        assert(lock.status === 200 || lock.status === 201, `lock ${lock.status}: ${JSON.stringify(lock.body?.error)}`);
        const seen = completionsSeen;
        const r = await startJob(e, { prompt: 'x', result_key: 'aijob.locked.object' });
        assert(r.status === 422 && r.body.error.code === 'SCHEMA_VALIDATION_FAILED', `expected 422, got ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
        await sleep(300);
        assert(completionsSeen === seen, 'the provider was called for a refused job');
    });

    await test('24b. Control: a schema lock that takes a string lets the text job land its answer', async () => {
        const lock = await json(`/v1/memory/${encodeURIComponent('aijob.locked.string')}/schema`, { method: 'PUT', headers: auth(e.token), body: JSON.stringify({ schema: { type: 'string' }, apply_to: 'exact' }) });
        assert(lock.status === 200 || lock.status === 201, `lock ${lock.status}: ${JSON.stringify(lock.body?.error)}`);
        const r = await startJob(e, { prompt: 'x', result_key: 'aijob.locked.string' });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const done = await waitForState(e, r.body.data.job_id, ['done', 'failed']);
        assert(done.state === 'done', `state ${done.state}: ${JSON.stringify(done.error)}`);
        assert((await readMemory(e, 'aijob.locked.string')).body.data.value === STUB_CONTENT, 'the answer landed');
    });

    // ── 25. The account and the starter as they are when the job runs (secaudit2026nov08 round 14) ──
    let g = await setupOwner('g');
    await pointAtStub(g);
    /** e's job holds the one slot until releaseHeld(); answers once its call reached the stub. */
    async function holdTheSlot(key: string): Promise<string> {
        holding = true;
        const heldBefore = held.length;
        const blocker = await startJob(e, { prompt: 'holds the one slot', result_key: key });
        assert(blocker.status === 202, `blocker ${blocker.status}: ${JSON.stringify(blocker.body?.error)}`);
        const began = Date.now();
        while (held.length <= heldBefore) {
            assert(Date.now() - began < 15_000, 'the blocker never reached the stub');
            await sleep(50);
        }
        return blocker.body.data.job_id as string;
    }

    await test('25a. A deactivated account\'s queued job waits with nothing paid, and runs to done after reactivation', async () => {
        const blocker = await holdTheSlot('aijob.gate.blocker1');
        const r = await startJob(g, { prompt: 'waits for its account', result_key: 'aijob.gate.waits' });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const id = r.body.data.job_id as string;
        const off = await json(`/v1/admin/owners/${g.name}/disable`, { method: 'POST', headers: auth(a.token) });
        assert(off.status === 200, `the operator deactivates the account: ${off.status} ${JSON.stringify(off.body?.error)}`);

        const seen = completionsSeen;
        releaseHeld();
        await waitForState(e, blocker, ['done']);
        await sleep(2_000);
        assert(completionsSeen === seen, `the provider was called ${completionsSeen - seen} time(s) for a deactivated account's job`);

        const on = await json(`/v1/admin/owners/${g.name}/enable`, { method: 'POST', headers: auth(a.token) });
        assert(on.status === 200, `reactivate: ${on.status} ${JSON.stringify(on.body?.error)}`);
        const again = await ownerSignIn(BASE, g.name, 'AiJobsTest1234');
        assert(again.status === 200, `sign in again: ${again.status}`);
        g = { ...g, token: again.body.data.token as string };
        const end = await waitForState(g, id, ['done', 'failed', 'cancelled'], 40_000);
        assert(end.state === 'done', `after reactivation: ${end.state} ${JSON.stringify(end.error)}`);
        assert(end.waiting === undefined, `the waiting sentence goes once it runs: ${end.waiting}`);
        assert((await readMemory(g, 'aijob.gate.waits')).body.data?.value === STUB_CONTENT, 'the answer landed after reactivation');
    });

    await test('25b. A job started by an agent the owner deleted before it ran ends AI_JOB_STARTER_GONE, and the provider hears nothing', async () => {
        const agent = await makeAgent(BASE, g, ['ai:use'], 'aijobgone');
        const s = await openSession(BASE, agent.token, 'aijob-gone');
        const blocker = await holdTheSlot('aijob.gate.blocker2');
        const started = await callTool(s, 'aimeat_ai_job_start', { prompt: 'started by an agent that leaves', result_key: 'aijob.gate.gone' });
        assert(!started.isError, `the agent's start: ${started.text}`);
        const id = started.data.job_id as string;
        const del = await json('/v1/agents/aijobgone', { method: 'DELETE', headers: auth(g.token) });
        assert(del.status === 200, `the owner deletes the agent: ${del.status} ${JSON.stringify(del.body?.error)}`);

        const seen = completionsSeen;
        releaseHeld();
        await waitForState(e, blocker, ['done']);
        const end = await waitForState(g, id, ['done', 'failed', 'cancelled']);
        assert(end.state === 'failed' && end.error?.code === 'AI_JOB_STARTER_GONE', `end ${end.state} ${JSON.stringify(end.error)}`);
        assert(completionsSeen === seen, `the provider was called ${completionsSeen - seen} time(s) for the job of a deleted agent`);
        assert((await readMemory(g, 'aijob.gate.gone')).status === 404, 'nothing was written');
    });

    await test('25c. Control: a job started by an agent that stays runs to done, as before', async () => {
        const agent = await makeAgent(BASE, g, ['ai:use'], 'aijobstays');
        const s = await openSession(BASE, agent.token, 'aijob-stays');
        const blocker = await holdTheSlot('aijob.gate.blocker3');
        const started = await callTool(s, 'aimeat_ai_job_start', { prompt: 'started by an agent that stays', result_key: 'aijob.gate.stays' });
        assert(!started.isError, `the agent's start: ${started.text}`);
        releaseHeld();
        await waitForState(e, blocker, ['done']);
        const end = await waitForState(g, started.data.job_id as string, ['done', 'failed', 'cancelled']);
        assert(end.state === 'done', `end ${end.state} ${JSON.stringify(end.error)}`);
        assert((await readMemory(g, 'aijob.gate.stays')).body.data?.value === STUB_CONTENT, 'the answer landed');
    });

    // ── 25d-25g (secaudit2026nov08b round 15) ──
    await test('25d. A deactivated account erased while its job waits: the job is let go, the provider hears nothing, and the next holder of the name finds no job', async () => {
        const h = await setupOwner('h');
        await pointAtStub(h);
        const blocker = await holdTheSlot('aijob.gate.blocker4');
        const r = await startJob(h, { prompt: 'waits, then its account is erased', result_key: 'aijob.gate.erased' });
        assert(r.status === 202, `start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const off = await json(`/v1/admin/owners/${h.name}/disable`, { method: 'POST', headers: auth(a.token) });
        assert(off.status === 200, `deactivate: ${off.status} ${JSON.stringify(off.body?.error)}`);
        const seen = completionsSeen;
        releaseHeld();
        await waitForState(e, blocker, ['done']);

        const del = await json(`/v1/owners/${h.name}`, { method: 'DELETE', headers: auth(a.token) });
        assert(del.status === 200, `the operator erases the account: ${del.status} ${JSON.stringify(del.body?.error)}`);
        assert((del.body.data.deletion_log as string[]).includes('ai_jobs:1'), `the erasure names the job it let go: ${JSON.stringify(del.body.data.deletion_log)}`);
        // Past the runner's next look at the account (ACCOUNT_RECHECK_MS, 15 s).
        await sleep(17_000);
        assert(completionsSeen === seen, `the provider was called ${completionsSeen - seen} time(s) for an erased account's job`);

        const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: h.name, display_name: 'Next holder', password: 'AiJobsTest1234' }) });
        assert(reg.status === 201, `the name is registered again: ${reg.status} ${JSON.stringify(reg.body?.error)}`);
        const tok = await ownerSignIn(BASE, h.name, 'AiJobsTest1234');
        const next: Owner = { ...h, token: tok.body.data.token as string };
        const jobs = await listJobs(next, '?state=all');
        assert(jobs.status === 200 && jobs.body.data.jobs.length === 0, `the next holder sees no job: ${JSON.stringify(jobs.body?.data ?? jobs.body?.error)}`);
        assert((await readMemory(next, 'aijob.gate.erased')).status === 404, 'no answer was written for the erased account');
    });

    await test('25e. An agent the owner took ai:use from: its queued job ends SCOPE_DENIED with the agent\'s page named, and the provider hears nothing', async () => {
        const agent = await makeAgent(BASE, g, ['ai:use', 'memory:write'], 'aijobnoai');
        const s = await openSession(BASE, agent.token, 'aijob-noai');
        const blocker = await holdTheSlot('aijob.gate.blocker5');
        const started = await callTool(s, 'aimeat_ai_job_start', { prompt: 'started by an agent that loses ai:use', result_key: 'aijob.gate.noai' });
        assert(!started.isError, `the agent's start: ${started.text}`);
        const id = started.data.job_id as string;
        const narrow = await json('/v1/agents/aijobnoai/scopes', { method: 'PATCH', headers: auth(g.token), body: JSON.stringify({ scopes: ['memory:write'] }) });
        assert(narrow.status === 200, `the owner takes ai:use away: ${narrow.status} ${JSON.stringify(narrow.body?.error)}`);

        const seen = completionsSeen;
        releaseHeld();
        await waitForState(e, blocker, ['done']);
        const end = await waitForState(g, id, ['done', 'failed', 'cancelled']);
        assert(end.state === 'failed' && end.error?.code === 'SCOPE_DENIED', `end ${end.state} ${JSON.stringify(end.error)}`);
        assert(/tab=agents&agent=aijobnoai/.test(end.error.message) && /yourself/.test(end.error.message), `the refusal names where to give it back: ${end.error.message}`);
        assert(completionsSeen === seen, `the provider was called ${completionsSeen - seen} time(s) for an agent without ai:use`);
        assert((await readMemory(g, 'aijob.gate.noai')).status === 404, 'nothing was written');
    });

    await test('25f. An app whose grant the owner revoked: its queued job ends AI_JOB_STARTER_GONE, and the provider hears nothing', async () => {
        await publishApp(g, 'jobrevoked.html', 'ai:use', "AIMEAT.ai.job.start({ prompt: 'x', result_key: 'k' })");
        const token = await appGrantToken(g, 'jobrevoked.html', 'ai:use');
        const blocker = await holdTheSlot('aijob.gate.blocker6');
        const r = await json('/v1/ai/jobs', { method: 'POST', headers: auth(token), body: JSON.stringify({ prompt: 'started by an app', result_key: 'aijob.gate.apprevoked' }) });
        assert(r.status === 202, `the app's start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const grants = await json('/v1/app-grants', { headers: auth(g.token) });
        const grant = (grants.body.data.grants as Array<{ grant_id: string; app: string }>).find(x => x.app === `${g.name}/jobrevoked.html`);
        assert(!!grant, `the app's grant is listed: ${JSON.stringify(grants.body?.data ?? grants.body?.error)}`);
        const rev = await json(`/v1/app-grants/${grant!.grant_id}`, { method: 'DELETE', headers: auth(g.token) });
        assert(rev.status === 200, `the owner revokes the app: ${rev.status} ${JSON.stringify(rev.body?.error)}`);

        const seen = completionsSeen;
        releaseHeld();
        await waitForState(e, blocker, ['done']);
        const end = await waitForState(g, r.body.data.job_id as string, ['done', 'failed', 'cancelled']);
        assert(end.state === 'failed' && end.error?.code === 'AI_JOB_STARTER_GONE', `end ${end.state} ${JSON.stringify(end.error)}`);
        assert(completionsSeen === seen, `the provider was called ${completionsSeen - seen} time(s) for a revoked app`);
        assert((await readMemory(g, 'aijob.gate.apprevoked')).status === 404, 'nothing was written');
    });

    await test('25g. Control: an app whose grant stands has its queued job run to done, as before', async () => {
        await publishApp(g, 'jobstands.html', 'ai:use', "AIMEAT.ai.job.start({ prompt: 'x', result_key: 'k' })");
        const token = await appGrantToken(g, 'jobstands.html', 'ai:use');
        const blocker = await holdTheSlot('aijob.gate.blocker7');
        const r = await json('/v1/ai/jobs', { method: 'POST', headers: auth(token), body: JSON.stringify({ prompt: 'started by an app that stays', result_key: 'aijob.gate.appstands' }) });
        assert(r.status === 202, `the app's start ${r.status}: ${JSON.stringify(r.body?.error)}`);
        releaseHeld();
        await waitForState(e, blocker, ['done']);
        const end = await waitForState(g, r.body.data.job_id as string, ['done', 'failed', 'cancelled']);
        assert(end.state === 'done', `end ${end.state} ${JSON.stringify(end.error)}`);
        assert((await readMemory(g, 'aijob.gate.appstands')).body.data?.value === STUB_CONTENT, 'the answer landed');
    });

    // ── 19a-19c: the same node, started again with the publish gate on ──
    releaseHeld();
    await stopServer(server);
    server = await startServer({ AIMEAT_PUBLISH_GATE: 'agents' });
    await gatedPart();

    // ── cleanup ──
    releaseHeld();
    await fake.close();
    await stopServer(server);
    await new Promise<void>(r => { if (stub) stub.close(() => r()); else r(); });
    cleanDbFile();

    console.log(`\n  ${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
})().catch(err => {
    console.error('SUITE CRASHED:', err);
    process.exit(1);
});
