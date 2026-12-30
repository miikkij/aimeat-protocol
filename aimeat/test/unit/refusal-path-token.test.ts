/**
 * @file test/unit/refusal-path-token.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A refused request to an address that holds a token in its path is written to the refusal
 *   log, sent to the organisation's monitoring and given to the usage watch without that token: a short
 *   digest stands in its place, so the same address refused twice still reads as the same one. The use
 *   kept: every other path is written as it was asked.
 * @usage cd aimeat && pnpm exec vitest run test/unit/refusal-path-token.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSocket, type Socket } from 'node:dgram';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { loadConfig } from '../../src/config.js';
import { configureSiem } from '../../src/services/siem/siem-export.js';
import {
  configureAuthAuditForTest, credentialDigest, onAuthFailureRecorded, recordAuthFailure, type RefusalLineFields,
} from '../../src/services/security/auth-audit.js';
import { refusalRecorder } from '../../src/middleware/refusal-recorder.js';
import { deny401 } from '../../src/auth/deny.js';

const TOKEN = 'Q0ne-Time_Link0123456789abcdefXYZ';
const seen = `~${credentialDigest(TOKEN)}`;
const base = { ...loadConfig({}).config, nodeId: 'test-node' };
let dir = '';
let file = '';
let udp: Socket;
let sent: string[] = [];
let heard: RefusalLineFields[] = [];
let stop: () => void = () => {};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'aimeat-refusal-path-'));
  file = join(dir, 'auth-failures.log');
  configureAuthAuditForTest(file, 1024 * 1024);
  sent = []; heard = [];
  stop = onAuthFailureRecorded((f) => { heard.push(f); });
  udp = createSocket('udp4');
  udp.on('message', (m) => { sent.push(m.toString('utf8')); });
  await new Promise<void>((r) => udp.bind(0, '127.0.0.1', () => r()));
  configureSiem({ ...base, siemSyslog: `udp://127.0.0.1:${(udp.address() as AddressInfo).port}` });
});
afterEach(() => {
  stop();
  configureSiem({ ...base });
  configureAuthAuditForTest('', 0);
  udp.close();
  rmSync(dir, { recursive: true, force: true });
});

/** The path written for one refused request. */
function written(path: string, reason = 'Authentication required'): RefusalLineFields {
  recordAuthFailure({ method: 'GET', path, ip: '203.0.113.9', host: 'node.example', userAgent: 'curl/8', hasCookie: false }, { status: 401, code: 'AUTH_REQUIRED', reason });
  return JSON.parse(readFileSync(file, 'utf-8').trim().split('\n').at(-1)!) as RefusalLineFields;
}

describe('a refused request to an address with a token in its path', () => {
  it('leaves the token out of the file, the monitoring and the usage watch, whichever code path refused it', async () => {
    const app = express();
    app.use(refusalRecorder());
    // One refused before any route is reached, and one refused by its own route.
    app.use((req, res, next) => { if (req.headers['x-early']) { deny401(req, res, 'The session has ended'); return; } next(); });
    app.get('/v1/kyc/links/:token', (_req, res) => { res.status(403).json({ error: { code: 'NOT_YOURS', message: 'This link is for another person' } }); });
    // Refused without a sentence of its own, and without a route: the recorder names the address instead.
    app.use((_req, res) => { res.status(403).end(); });

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', () => r()));
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect((await fetch(`${at}/v1/kyc/links/${TOKEN}`, { headers: { 'x-early': '1' } })).status).toBe(401);
      expect((await fetch(`${at}/v1/kyc/links/${TOKEN}`)).status).toBe(403);
      expect((await fetch(`${at}/v1/download/${TOKEN}`)).status).toBe(403);
      await expect.poll(() => sent.length, { timeout: 3000 }).toBe(3);
    } finally { server.closeAllConnections(); server.close(); }

    expect(heard.map((f) => f.path).slice(0, 2)).toEqual([`/v1/kyc/links/${seen}`, `/v1/kyc/links/${seen}`]);
    for (const text of [readFileSync(file, 'utf-8'), sent.join('\n'), JSON.stringify(heard)]) expect(text).not.toContain(TOKEN);
  });

  it.each([
    [`/v1/invitations/${TOKEN}`, `/v1/invitations/${seen}`],
    [`/v1/invitations/${TOKEN}/accept`, `/v1/invitations/${seen}/accept`],
    [`/V1/KYC/links/${TOKEN}/`, `/V1/KYC/links/${seen}/`],
    [`/v1/exports/download/${TOKEN}`, `/v1/exports/download/${seen}`],
    [`/v1/download/${TOKEN}`, `/v1/download/${seen}`],
    [`/v1/upload/${TOKEN}/complete`, `/v1/upload/${seen}/complete`],
    [`/v1/reuse/files/${TOKEN}/report.pdf`, `/v1/reuse/files/${seen}/report.pdf`],
    [`/v1/connections/media/${TOKEN}/photo.jpg`, `/v1/connections/media/${seen}/photo.jpg`],
    [`/v1/oauth-rounds/${TOKEN}/approve`, `/v1/oauth-rounds/${seen}/approve`],
    [`/v1/docsign/wallet/${TOKEN}/request`, `/v1/docsign/wallet/${seen}/request`],
    [`/v1/docsign/wallet/${TOKEN}/document/${TOKEN}`, `/v1/docsign/wallet/${seen}/document/${seen}`],
    [`/v1/docsign/requests/r-1/wallet/${TOKEN}`, `/v1/docsign/requests/r-1/wallet/${seen}`],
    [`/p/${TOKEN}/page.html`, `/p/${seen}/page.html`],
    // A code a person types is short, so its digest would give it away: the parameter's name stands there.
    ['/v1/agents/verify/info/WDJB-MJHT', '/v1/agents/verify/info/:code'],
    ['/v1/ecosystem-apps/WDJB-MJHT/approve', '/v1/ecosystem-apps/:code/approve'],
  ])('%s', (path, expected) => {
    const row = written(path, `credential refused at ${path}`);
    expect(row.path).toBe(expected);
    expect(row.reason).toBe(`credential refused at ${expected}`);
  });

  it('use kept: another path is written as it was asked', () => {
    for (const path of ['/v1/memory/notes.week-52', '/v1/admin/security/incidents', '/v1/kyc/acme/customers/c-1', '/v1/ecosystem-apps/drum-news/data',
      '/v1/docsign/wallet/response', '/v1/pub/alice@node/p/notes', '/v1/upload', '/v1/docsign/requests/r-1/wallet']) {
      expect(written(path).path).toBe(path);
    }
  });
});
