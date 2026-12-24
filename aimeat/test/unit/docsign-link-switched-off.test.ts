/**
 * @file docsign-link-switched-off.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The routes of the mailed signing link while document signing is switched off (security
 *   review portion 51, C3): a signing request answers what the other signing routes answer and nothing
 *   is signed; a quote's link is not asked that question; with signing on, the link works as before.
 *   And what a caller reads when the storage fails inside a signing route (F-d0c8d2a44e): the server's
 *   fixed sentence, never the text of the exception. Real routers over a SQLite storage in memory.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { hideInternalErrorText } from '../../src/middleware/internal-error-text.js';
import { sha256Hex } from '../../src/services/docsign/statement.js';
import { createAcceptanceRequest } from '../../src/services/docsign/email-link.js';
import { docsignLinkRouter } from '../../src/routes/docsign/docsign-link.js';
import { docsignRouter } from '../../src/routes/docsign.js';

const NODE = 'node-dl51';
const ALICE = `alice@${NODE}`;
let storage: Storage;
let config: AimeatConfig;
let server: Server;
let base = '';

beforeEach(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  config = { ...loadConfig({}).config, nodeId: NODE, docsignEnabled: true };
  setThisNodeId(NODE);
  const key = await generateKeyPair();
  await storage.setNodeKey(key.publicKey, key.privateKey);
  const now = '2026-01-01T00:00:00.000Z';
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
  const app = express();
  app.use(express.json());
  app.use(hideInternalErrorText());
  app.use(docsignLinkRouter(config, storage));
  app.use(docsignRouter(config, storage));
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterEach(() => new Promise<void>((r) => { server.close(() => r()); }));

const mailed = (kind: string) => createAcceptanceRequest({ storage, config }, ALICE, {
  title: 'Agreement', document: { sha256: sha256Hex(`doc ${kind}`), name: 'agreement.pdf', size: 10 }, email: 'carol@example.com',
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(), subject: { kind, id: 'x1' },
});
async function press(id: string, token: string, act: 'card' | 'sign') {
  const res = await fetch(`${base}/v1/docsign/link/${id}/${act}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
  return { status: res.status, body: await res.json() as { ok: boolean; error?: { code: string; message: string }; data?: Record<string, unknown> } };
}
const stored = async (id: string) => (await storage.getMemory('sys:docsign', `docsign.req.${id}`))!.value as { state: string; signatures: Record<string, unknown> };

describe('a signing request\'s link while signing is switched off (C3)', () => {
  it('answers what the other signing routes answer, and nothing is signed', async () => {
    const { request, token } = await mailed('agreement');
    config.docsignEnabled = false;
    for (const act of ['card', 'sign'] as const) {
      expect(await press(request.id, token, act), act).toMatchObject({ status: 404, body: { ok: false, error: { code: 'FEATURE_DISABLED' } } });
    }
    expect(await stored(request.id)).toMatchObject({ state: 'open', signatures: {} });
    // Switched on again, the same link still works: nothing was used up.
    config.docsignEnabled = true;
    expect((await press(request.id, token, 'sign')).status).toBe(200);
    expect((await stored(request.id)).state).toBe('complete');
  });

  it('designed use: with signing on the link shows the request and signs it', async () => {
    const { request, token } = await mailed('agreement');
    const card = await press(request.id, token, 'card');
    expect(card.status).toBe(200);
    expect(card.body.data!.card).toMatchObject({ id: request.id, email: 'carol@example.com' });
    expect((await press(request.id, token, 'sign')).body.data!.accepted).toMatchObject({ email: 'carol@example.com', method: 'link' });
  });

  it('a wrong link answers as a wrong link, not whether signing is on', async () => {
    const { request } = await mailed('agreement');
    config.docsignEnabled = false;
    expect(await press(request.id, 'not-the-token', 'card')).toMatchObject({ status: 404, body: { error: { code: 'LINK_NOT_VALID' } } });
  });

  it('unchanged: a quote\'s link is judged by its quote', async () => {
    const { request, token } = await mailed('quote');
    config.docsignEnabled = false;
    // No such quote exists here, which is the refusal a quote's link has; the whole chain is e2e-quote-to-payment.
    expect(await press(request.id, token, 'card')).toMatchObject({ status: 404, body: { error: { code: 'LINK_NOT_VALID' } } });
  });
});

describe('what a caller reads when the storage fails (F-d0c8d2a44e)', () => {
  it('the server\'s own sentence, without the exception\'s text', async () => {
    const real = storage.getMemory.bind(storage);
    (storage as unknown as Record<string, unknown>).getMemory = async (ns: string, key: string) => {
      if (ns === 'sys:docsign') throw new Error('relation "Memory" column "ownerGaii" at host db-internal');
      return real(ns, key);
    };
    const res = await fetch(`${base}/v1/docsign/lookup/${'a'.repeat(64)}`);
    const body = await res.json() as { ok: boolean; error: { code: string; message: string } };
    expect({ status: res.status, ok: body.ok }).toEqual({ status: 500, ok: false });
    expect(body.error.message).toContain('The server could not finish this request');
    expect(JSON.stringify(body)).not.toMatch(/ownerGaii|db-internal|relation/);
  });
});
