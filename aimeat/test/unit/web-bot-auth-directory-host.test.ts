/**
 * @file test/unit/web-bot-auth-directory-host.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Web Bot Auth key directory (GET /.well-known/http-message-signatures-directory) is
 *   signed with the node's key for the node's own addresses only. The signature says "this key belongs to
 *   the host that was asked", so a request that names another host in its Host header gets the keys with no
 *   signature. The node's own address, with its port, in capitals and by each name it serves, and a
 *   request with no Host header, get a signature that verifies.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/web-bot-auth-directory-host.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 66).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import * as ed from '@noble/ed25519';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { wellknownRouter } from '../../src/routes/wellknown.js';
import { resetWebBotAuth } from '../../src/services/request/web-bot-auth.js';
import type { Storage } from '../../src/storage/interface.js';

const PATH = '/.well-known/http-message-signatures-directory';
let server: http.Server;
let port = 0;
let publicKey = '';

beforeAll(async () => {
  resetWebBotAuth();
  const key = await generateKeyPair();
  publicKey = key.publicKey;
  const config = {
    ...loadConfig().config, nodeId: 'node.example', baseUrl: 'https://node.example:8443', appHost: 'apps.node.example',
  } as AimeatConfig;
  const app = express();
  app.use(wellknownRouter(config, { getNodeKey: async () => key } as unknown as Storage));
  server = http.createServer({ requireHostHeader: false }, app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => { resetWebBotAuth(); await new Promise(r => server.close(r)); });

interface Answer { status: number; headers: Record<string, string>; body: { keys: Array<{ x: string }> } }

/** One raw request, so the Host header is exactly what is given, or absent. */
async function ask(host: string | null): Promise<Answer> {
  const text = await new Promise<string>((resolve, reject) => {
    let got = '';
    const s = net.connect(port, '127.0.0.1', () => s.write(`GET ${PATH} HTTP/1.0\r\n${host === null ? '' : `Host: ${host}\r\n`}\r\n`));
    s.on('data', d => { got += d.toString('utf8'); });
    s.on('end', () => resolve(got));
    s.on('error', reject);
  });
  const [head, ...rest] = text.split('\r\n\r\n');
  const [first, ...lines] = head!.split('\r\n');
  return {
    status: Number(first!.split(' ')[1]),
    headers: Object.fromEntries(lines.map(l => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()])),
    body: JSON.parse(rest.join('\r\n\r\n')),
  };
}

/** Whether the answer is signed by the node's key for `authority`. */
async function signedFor(a: Answer, authority: string): Promise<boolean> {
  const input = a.headers['signature-input'];
  const signature = /:(.*):/.exec(a.headers.signature ?? '')?.[1];
  if (!input || !signature) return false;
  return ed.verifyAsync(
    new Uint8Array(Buffer.from(signature, 'base64')),
    new TextEncoder().encode(`"@authority";req: ${authority}\n"@signature-params": ${input.replace(/^sig1=/, '')}`),
    new Uint8Array(Buffer.from(publicKey, 'base64')),
  );
}

describe('the signature on the key directory', () => {
  it.each(['other.example', 'node.example.other.example', 'node.example:9999', 'other.example:8443', '127.0.0.1'])(
    'is not given for %s, and the keys are', async (host) => {
      const a = await ask(host);
      expect(a.status).toBe(200);
      expect(Buffer.from(a.body.keys[0]!.x, 'base64url').toString('base64')).toBe(publicKey);
      expect(a.headers).not.toHaveProperty('signature');
      expect(a.headers).not.toHaveProperty('signature-input');
    });

  it.each([
    ['node.example:8443', 'node.example:8443'], ['NODE.example:8443', 'node.example:8443'],
    ['node.example', 'node.example'], ['apps.node.example', 'apps.node.example'],
  ])('is given for %s, an address of this node', async (host, authority) => {
    const a = await ask(host);
    expect(a.status).toBe(200);
    expect(await signedFor(a, authority)).toBe(true);
  });

  it('is given for the node\'s address when the request names no host', async () => {
    expect(await signedFor(await ask(null), 'node.example:8443')).toBe(true);
  });
});
