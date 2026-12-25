/**
 * @file test/unit/ws-upgrade.test.ts
 * @description The upgrade credential reader (src/auth/ws-upgrade.ts), with the token check stubbed:
 *   that the header wins, that a ticket is spent once and opens one socket kind, and that a session
 *   token in the URL (?token=, removed in 4.0.0) is refused, with nothing counted or logged. Secrets
 *   audit 2026-10-09, d3. The same rules run against a live node in e2e-realtime-rooms,
 *   e2e-personal-tunnel and e2e-connect-tunnel.
 * @version-history
 *   v1.2.0 — 2026-12-25 — ?token= has one answer, the refusal; the branch for a node before 4.0.0 is gone.
 *   v1.1.0 — 2026-10-13 — Version-aware on WS_QUERY_TOKEN_REMOVED_IN: below it an accepted ?token= is
 *     counted and logged, as before; from it the form is refused with WS_QUERY_TOKEN_DISABLED even when
 *     switched on, nothing is counted or logged. A token that does not verify is refused through the
 *     Authorization header on both.
 *   v1.0.0 — 2026-10-09 — Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage } from 'node:http';
import { PassThrough } from 'node:stream';

const warn = vi.fn();
const incrementTyped = vi.fn();
vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: (...a: unknown[]) => warn(...a), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../src/services/stats.js', () => ({
  getStats: () => ({ incrementTyped: (...a: unknown[]) => incrementTyped(...a) }),
}));
// Every token "verifies" to a principal named after it, except 'bad'; 'revoked' is revoked.
vi.mock('../../src/auth/jwt.js', () => ({
  verifyJWT: async (t: string) => (t === 'bad' ? null : { sub: `sub-of-${t}`, owner: 'o', node: 'n', roles: ['owner'], exp: 0 }),
}));
vi.mock('../../src/auth/middleware.js', () => ({
  credentialRevoked: async (t: string) => t === 'revoked',
}));

import { authenticateUpgrade, mintSocketTicket, refuseUpgrade, SOCKET_KINDS } from '../../src/auth/ws-upgrade.js';
import { WS_QUERY_TOKEN_REMOVED_IN } from '../../src/config/security.js';

function req(query: string, authorization?: string): { request: IncomingMessage; url: URL } {
  const url = new URL(`http://node.test/v1/realtime/ws?${query}`);
  return { request: { headers: authorization ? { authorization } : {} } as IncomingMessage, url };
}

describe('authenticateUpgrade', () => {
  beforeEach(() => { warn.mockClear(); incrementTyped.mockClear(); });

  it('takes the Authorization header first, and nothing is counted', async () => {
    const { request, url } = req('token=q', 'Bearer h');
    const a = await authenticateUpgrade(request, url, 'realtime');
    expect(a).toMatchObject({ outcome: 'verified', token: 'h', via: 'header' });
    expect(incrementTyped).not.toHaveBeenCalled();
  });

  it('spends a ticket once, for its own socket kind only', async () => {
    const t = mintSocketTicket('realtime', 'tk', 'sub-of-tk');
    const first = await authenticateUpgrade(req(`ticket=${t}`).request, req(`ticket=${t}`).url, 'realtime');
    expect(first).toMatchObject({ outcome: 'verified', token: 'tk', via: 'ticket' });
    const again = await authenticateUpgrade(req(`ticket=${t}`).request, req(`ticket=${t}`).url, 'realtime');
    expect(again).toMatchObject({ outcome: 'refused', status: 401, code: 'INVALID_TICKET' });

    const other = mintSocketTicket('personal-tunnel', 'tk', 'sub-of-tk');
    const wrong = await authenticateUpgrade(req(`ticket=${other}`).request, req(`ticket=${other}`).url, 'realtime');
    expect(wrong).toMatchObject({ outcome: 'refused', code: 'TICKET_WRONG_SOCKET' });
  });

  it('re-verifies the token behind a ticket: a revoked one opens nothing', async () => {
    const t = mintSocketTicket('connect-tunnel', 'revoked', 'sub-of-revoked');
    const a = await authenticateUpgrade(req(`ticket=${t}`).request, req(`ticket=${t}`).url, 'connect-tunnel');
    expect(a).toMatchObject({ outcome: 'refused', code: 'CREDENTIAL_REVOKED' });
  });

  it('refuses ?token= with WS_QUERY_TOKEN_DISABLED on every socket kind, and counts and logs nothing', async () => {
    for (const kind of SOCKET_KINDS) {
      const { request, url } = req('token=canary-jwt-9d1e');
      const a = await authenticateUpgrade(request, url, kind);
      expect(a).toMatchObject({ outcome: 'refused', status: 401, code: 'WS_QUERY_TOKEN_DISABLED' });
      expect(JSON.stringify(a)).toContain(`removed in ${WS_QUERY_TOKEN_REMOVED_IN}`);
      expect(JSON.stringify(a)).not.toContain('canary-jwt-9d1e');
    }
    expect(incrementTyped).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('answers none when there is no credential, and refuses a token that does not verify', async () => {
    expect(await authenticateUpgrade(req('room=r').request, req('room=r').url, 'realtime')).toEqual({ outcome: 'none' });
    // The form is refused before its token is read.
    expect(await authenticateUpgrade(req('token=bad').request, req('token=bad').url, 'realtime'))
      .toMatchObject({ outcome: 'refused', code: 'WS_QUERY_TOKEN_DISABLED' });
    expect(await authenticateUpgrade(req('room=r', 'Bearer bad').request, req('room=r').url, 'realtime'))
      .toMatchObject({ outcome: 'refused', code: 'INVALID_TOKEN' });
  });
});

describe('refuseUpgrade', () => {
  it('writes the status, the X-AIMEAT-Error header and the envelope, then closes', () => {
    const socket = new PassThrough();
    let written = '';
    socket.on('data', (c: Buffer) => { written += c.toString(); });
    const destroy = vi.spyOn(socket, 'destroy');
    refuseUpgrade(socket, 401, 'INVALID_TICKET', 'spent');
    expect(written.startsWith('HTTP/1.1 401 Unauthorized\r\n')).toBe(true);
    expect(written).toContain('X-AIMEAT-Error: INVALID_TICKET\r\n');
    expect(written).toContain('{"ok":false,"error":{"code":"INVALID_TICKET","message":"spent"}}');
    expect(destroy).toHaveBeenCalled();
  });
});
