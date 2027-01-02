/**
 * @file test/unit/answers-in-the-envelope.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Core 2027-01, HTTP-01 and HTTP-02: a JSON answer in AIMEAT's own format carries the
 *   response envelope, and a refusal says what to do next. Two parts:
 *   - the endpoints that answered a flat object until 2027-01-02, asked over HTTP: each answer is the
 *     envelope, and the fields a client read before it are still there;
 *   - a reading of `src/`: an answer written by hand (`.json({ … })`) is refused unless it is built with
 *     success() or error(), or its file is listed below with the format it speaks. An endpoint of
 *     another protocol answers in that protocol's format.
 * @structure envelope checks over HTTP · the reading of src/ with ANOTHER_FORMAT
 * @usage cd aimeat && pnpm exec vitest run test/unit/answers-in-the-envelope.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type Response } from 'express';
import { generateKeyPair } from 'jose';
import { twoProviders, people, NODE } from './erasure-test-kit.js';
import { buildTestZip } from '../helpers/package-zip.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateUploadToken, initUploadTokenKeys } from '../../src/services/upload/token.js';
import { besideEnvelope, FLAT_ANSWERS_REMOVED_IN } from '../../src/middleware/flat-answer.js';
import { uploadRouter } from '../../src/routes/upload.js';
import { libsRouter } from '../../src/routes/libs.js';
import { portalRouter } from '../../src/routes/portal.js';
import { adminRouter } from '../../src/routes/admin.js';
import { agentSkillsDiscoveryRouter } from '../../src/routes/agent-skills-discovery.js';

type Body = Record<string, unknown> & { data?: Record<string, unknown>; error?: { code: string; message: string; details?: unknown }; hints?: { next_actions: unknown[] } };

const { names, storageOf } = twoProviders(['sqlite']);
let server: Server;
let config: AimeatConfig;
let base: string;

beforeAll(async () => {
  setThisNodeId(NODE);
  const keys = await generateKeyPair('EdDSA', { extractable: true });
  initUploadTokenKeys(keys.privateKey as CryptoKey, keys.publicKey as CryptoKey);
  const storage = storageOf(names[0]);
  config = { ...loadConfig({}).config, nodeId: NODE, adminPassword: 'the-admin-password-here', publishGate: 'off', adminAuthRateLimitMax: 100 };
  server = express()
    .use(uploadRouter(config, storage))
    .use(express.json())
    .use(libsRouter(config, storage), portalRouter(config, storage), adminRouter(config, storage), agentSkillsDiscoveryRouter(config, storage))
    .listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });

async function ask(method: string, path: string, body?: RequestInit['body'], headers: Record<string, string> = {}): Promise<{ status: number; body: Body }> {
  const res = await fetch(base + path, { method, body, headers });
  return { status: res.status, body: await res.json() as Body };
}

/** The members HTTP-01 names, and exactly one of `data` and `error`. */
function expectEnvelope(body: Body, ok: boolean): void {
  expect(body).toMatchObject({ ok, protocol: 'aimeat', version: 'v1', node: NODE });
  expect(Number.isNaN(Date.parse(body.timestamp as string))).toBe(false);
  expect(String(body.request_id)).not.toHaveLength(0);
  expect([body.data !== undefined, body.error !== undefined]).toEqual([ok, !ok]);
}
function expectRefusal(body: Body, code: string): void {
  expectEnvelope(body, false);
  expect(body.error!.code).toBe(code);
  expect(body.error!.message.length).toBeGreaterThan(0);
  expect(body.hints!.next_actions.length).toBeGreaterThan(0);
}

describe('an upload answers in the envelope', () => {
  const mint = async (utype: 'storage' | 'extension' | 'skill', meta: Record<string, unknown>, maxBytes = 100_000) => {
    const p = await people(storageOf(names[0]));
    return `/v1/upload/${await generateUploadToken({ utype, sub: p.aliceGhii, meta, maxBytes, contentType: 'application/octet-stream' })}`;
  };

  it('a stored file: the facts are in data, and the earlier fields stay beside it', async () => {
    const put = await ask('PUT', await mint('storage', { key: 'notes.txt', mime_type: 'text/plain' }), 'hello');
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expectEnvelope(put.body, true);
    expect(put.body.data).toMatchObject({ type: 'storage', key: 'notes.txt', size: 5 });
    expect(put.body).toMatchObject({ success: true, type: 'storage', key: 'notes.txt', size: 5, embed_url: put.body.data!.embed_url });
  });

  it('a refused token, an empty body and a file that is too large', async () => {
    const bad = await ask('PUT', '/v1/upload/not-a-token', 'x');
    expect(bad.status).toBe(401);
    expectRefusal(bad.body, 'TOKEN_INVALID');
    expect(bad.body).toMatchObject({ success: false, message: bad.body.error!.message });
    expectRefusal((await ask('PUT', await mint('storage', { key: 'a.txt' }))).body, 'EMPTY_BODY');
    expectRefusal((await ask('PUT', await mint('storage', { key: 'a.txt' }, 3), 'four')).body, 'FILE_TOO_LARGE');
  });

  it('the second step of a direct upload', async () => {
    expectRefusal((await ask('POST', '/v1/upload/not-a-token/complete')).body, 'TOKEN_INVALID');
    expectRefusal((await ask('POST', `${await mint('storage', { key: 'a.txt' })}/complete`)).body, 'NOT_DIRECT');
  });

  it('a skill ZIP with a path outside the folder names the reason in the details', async () => {
    const zip = await buildTestZip({}, [{ name: '../SKILL.md', content: 'x' }]);
    const put = await ask('PUT', await mint('skill', {}), new Uint8Array(zip));
    expect(put.status).toBe(422);
    expectRefusal(put.body, 'SKILL_INVALID');
    expect(put.body.code).toBeTruthy();
    expect(put.body.error!.details).toEqual({ reason: put.body.code });
  });

  it('an extension ZIP that does not parse', async () => {
    expectRefusal((await ask('PUT', await mint('extension', {}), 'not a zip')).body, 'VALIDATION_FAILED');
  });
});

describe('the old fields beside the envelope', () => {
  const fakeRes = () => { const headers: Record<string, string> = {}; return { headers, set: (h: Record<string, string>) => { Object.assign(headers, h); } }; };

  it('are announced with the Deprecation header, and gone from the release that removes them', () => {
    const before = fakeRes();
    expect(besideEnvelope(before as unknown as Response, { key: 'a' }, '5.1.0')).toEqual({ key: 'a' });
    expect(before.headers).toEqual({ Deprecation: 'true', 'X-AIMEAT-Removed-In': FLAT_ANSWERS_REMOVED_IN });
    const after = fakeRes();
    expect(besideEnvelope(after as unknown as Response, { key: 'a' }, FLAT_ANSWERS_REMOVED_IN)).toEqual({});
    expect(after.headers).toEqual({});
  });
});

describe('the other endpoints that answered an object of their own', () => {
  it('GET /v1/build: the software version is in data.version', async () => {
    const { body } = await ask('GET', '/v1/build');
    expectEnvelope(body, true);
    expect(body.data!.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(body).toMatchObject({ build: body.data!.build, commit: body.data!.commit, started_at: body.data!.started_at, seeds: body.data!.seeds });
  });

  it('GET /v1/libs', async () => {
    const { body } = await ask('GET', '/v1/libs');
    expectEnvelope(body, true);
    expect((body.data!.libraries as unknown[]).length).toBeGreaterThan(5);
    expect(body.libraries).toEqual(body.data!.libraries);
  });

  it('GET /v1/portal/prompt/:platformId with a platform that does not exist', async () => {
    expectRefusal((await ask('GET', '/v1/portal/prompt/nosuch-mcp')).body, 'NOT_FOUND');
  });

  it('the setup page\'s calls', async () => {
    const json = { 'Content-Type': 'application/json' };
    const withPassword = { ...json, 'X-Admin-Password': 'the-admin-password-here' };
    const refused = await ask('POST', '/v1/admin/setup/auth', '{}', { ...json, 'X-Admin-Password': 'wrong' });
    expect(refused.status).toBe(401);
    expectRefusal(refused.body, 'INVALID_ADMIN_PASSWORD');
    const auth = await ask('POST', '/v1/admin/setup/auth', '{}', withPassword);
    expectEnvelope(auth.body, true);
    expect(auth.body.session_id).toBe(auth.body.data!.session_id);

    expectRefusal((await ask('POST', '/v1/admin/setup/register', '{}', { ...json, 'X-Admin-Password': 'wrong' })).body, 'INVALID_ADMIN_PASSWORD');
    const register = (b: unknown) => ask('POST', '/v1/admin/setup/register', JSON.stringify(b), withPassword);
    expectRefusal((await register({})).body, 'INVALID_INPUT');
    expectRefusal((await register({ name: 'no such name!' })).body, 'INVALID_NAME');
    expectRefusal((await register({ name: 'olga' })).body, 'INVALID_INPUT');
    expectRefusal((await register({ name: 'olga', password: 'a' })).body, 'WEAK_PASSWORD');
  });

  it('a skill that does not exist under /.well-known/agent-skills', async () => {
    expectRefusal((await ask('GET', '/.well-known/agent-skills/nosuch/SKILL.md')).body, 'NOT_FOUND');
    expectRefusal((await ask('GET', '/.well-known/agent-skills/NO..SUCH/SKILL.md')).body, 'NOT_FOUND');
  });
});

/**
 * The files whose hand-written answers are not in AIMEAT's own format, with the format they speak. A new
 * file belongs here only when another protocol, or a document format, decides what the answer looks like.
 */
const ANOTHER_FORMAT: Record<string, string> = {
  'auth/credential-strategies.ts': 'UCP',
  'mcp/index.ts': 'MCP JSON-RPC',
  'mcp/legacy-sessions.ts': 'MCP JSON-RPC',
  'mcp/modern-endpoint.ts': 'MCP JSON-RPC',
  'mcp/unauthenticated-answer.ts': 'MCP JSON-RPC',
  'middleware/input-junk.ts': 'MCP JSON-RPC',
  'mcp/oauth-approved-clients.ts': 'OAuth 2.0',
  'mcp/oauth-client-auth.ts': 'OAuth 2.0',
  'mcp/oauth-consent-info.ts': 'OAuth 2.0',
  'mcp/oauth-jwt-bearer.ts': 'OAuth 2.0',
  'mcp/oauth-metadata.ts': 'OAuth 2.0',
  'mcp/oauth-register.ts': 'OAuth 2.0',
  'mcp/oauth-token-revoke.ts': 'OAuth 2.0',
  'mcp/oauth.ts': 'OAuth 2.0',
  'routes/agents/device-auth.ts': 'OAuth 2.0 device authorization',
  'routes/agents-v2/token.ts': 'OAuth 2.0',
  'routes/ecosystem-apps.ts': 'OAuth 2.0',
  'routes/parties.ts': 'OAuth 2.0',
  'routes/agents-v2/card.ts': 'JWKS',
  'routes/commerce-acp.ts': 'Agentic Commerce Protocol',
  'routes/ucp-checkout.ts': 'UCP',
  'routes/llm-proxy.ts': 'OpenAI API',
  'routes/webmcp.ts': 'WebMCP',
  'routes/dsp/index.ts': 'Dataspace Protocol',
  'routes/subdomain-origin-docs.ts': 'MCP server card',
  'routes/wellknown.ts': 'discovery documents under /.well-known',
};

describe('an answer written by hand in src/', () => {
  const src = join(import.meta.dirname, '..', '..', 'src');
  const files = readdirSync(src, { recursive: true, encoding: 'utf-8' })
    .filter((f) => f.endsWith('.ts') && !f.split(sep).includes('__tests__'))
    // The connector's own local server (src/cli) speaks to the programs on that computer, not for the node.
    .filter((f) => !f.startsWith(`cli${sep}`) && !f.startsWith('static'))
    .map((f) => join(src, f));

  /** The text of each object literal passed to `.json(` in the file, comments left out. */
  function literals(text: string): string[] {
    const code = text.replace(/^\s*(?:\*|\/\/|\/\*).*$/gm, '');
    const out: string[] = [];
    for (let at = code.indexOf('.json({'); at >= 0; at = code.indexOf('.json({', at + 1)) {
      if (code.slice(0, at).endsWith('express')) continue; // the body parser's options
      let depth = 0, end = at + 6;
      do { depth += code[end] === '{' ? 1 : code[end] === '}' ? -1 : 0; end++; } while (depth > 0 && end < code.length);
      out.push(code.slice(at + 6, end));
    }
    return out;
  }
  const byHand = new Map<string, string[]>();
  for (const file of files) {
    const found = literals(readFileSync(file, 'utf-8')).filter((l) => !/\.\.\.(?:success|error|envelope)\b/.test(l));
    if (found.length) byHand.set(relative(src, file).split(sep).join('/'), found);
  }

  it('is in the envelope, or its file is listed with the format it speaks', () => {
    const unlisted = [...byHand].filter(([f]) => !ANOTHER_FORMAT[f]).map(([f, l]) => `${f}: ${l[0].replace(/\s+/g, ' ').slice(0, 120)}`);
    expect(unlisted, 'build the answer with success() or error() from middleware/envelope.ts').toEqual([]);
  });

  it('a listed file answers nothing in a half-made form of AIMEAT\'s own format', () => {
    const own = [...byHand].filter(([f]) => ANOTHER_FORMAT[f])
      .flatMap(([f, l]) => l.filter((x) => /^\{\s*(?:ok|success)\s*:/.test(x)).map((x) => `${f}: ${x.replace(/\s+/g, ' ').slice(0, 120)}`));
    expect(own).toEqual([]);
  });

  it('the list names no file that has none', () => {
    expect(Object.keys(ANOTHER_FORMAT).filter((f) => !byHand.has(f))).toEqual([]);
  });
});
