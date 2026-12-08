/**
 * @file test/unit/mcp-oauth-client-auth.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How POST /v1/mcp/token reads a client's credentials: from the body (client_secret_post),
 *   from an HTTP Basic header (client_secret_basic, RFC 6749 §2.3.1, with both parts form-urlencoded),
 *   or as a client_id alone (a public client). A request that uses two methods at once, or names one
 *   client in the header and another in the body, is refused; a malformed header is refused
 *   invalid_client. Registration keeps the method a client asked for when the node offers it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-oauth-client-auth.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial: client_secret_basic at the token endpoint.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import {
    clientAuthFails, registeredAuthMethod, tokenClientCredentials, TOKEN_ENDPOINT_AUTH_METHODS,
} from '../../src/mcp/oauth-client-auth.js';

const basic = (id: string, secret: string) =>
    `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64')}`;

describe('tokenClientCredentials', () => {
    it('reads client_id and client_secret from the body when no Basic header is sent', () => {
        const r = tokenClientCredentials(undefined, { client_id: 'c1', client_secret: 's1' });
        expect(r).toEqual({ ok: true, clientId: 'c1', clientSecret: 's1', viaBasic: false });
    });

    it('reads them from a Basic header, decoding the form-urlencoded parts', () => {
        const r = tokenClientCredentials(basic('mcp-client-1', 'a:b c+%'), {});
        expect(r).toEqual({ ok: true, clientId: 'mcp-client-1', clientSecret: 'a:b c+%', viaBasic: true });
    });

    it('reads a "+" in a Basic part as a space, as form-urlencoding does', () => {
        const header = `Basic ${Buffer.from('id:sec+ret').toString('base64')}`;
        const r = tokenClientCredentials(header, {});
        expect(r.ok && r.clientSecret).toBe('sec ret');
    });

    it('takes the scheme name in any case', () => {
        const r = tokenClientCredentials(basic('c1', 's1').replace('Basic', 'bAsIc'), {});
        expect(r.ok && r.viaBasic).toBe(true);
    });

    it('accepts a body client_id that names the same client as the header', () => {
        const r = tokenClientCredentials(basic('c1', 's1'), { client_id: 'c1' });
        expect(r).toEqual({ ok: true, clientId: 'c1', clientSecret: 's1', viaBasic: true });
    });

    it('leaves a Bearer header to the body: it is not client authentication', () => {
        const r = tokenClientCredentials('Bearer abc', { client_id: 'c1' });
        expect(r).toEqual({ ok: true, clientId: 'c1', clientSecret: undefined, viaBasic: false });
    });

    it('FAILURE: a secret in both the header and the body is two methods: 400 invalid_request', () => {
        const r = tokenClientCredentials(basic('c1', 's1'), { client_secret: 's1' });
        expect(r).toMatchObject({ ok: false, status: 400, error: 'invalid_request' });
    });

    it('FAILURE: a body client_id that names another client than the header: 400 invalid_request', () => {
        const r = tokenClientCredentials(basic('c1', 's1'), { client_id: 'c2' });
        expect(r).toMatchObject({ ok: false, status: 400, error: 'invalid_request' });
    });

    it.each([
        ['no colon', `Basic ${Buffer.from('justanid').toString('base64')}`],
        ['an empty client id', `Basic ${Buffer.from(':secret').toString('base64')}`],
        ['no credentials at all', 'Basic '],
    ])('FAILURE: a malformed Basic header (%s): 401 invalid_client', (_label, header) => {
        const r = tokenClientCredentials(header, {});
        expect(r).toMatchObject({ ok: false, status: 401, error: 'invalid_client' });
    });

    it('FAILURE: a broken percent escape does not throw, and the secret does not match', () => {
        const client = { clientSecret: createHash('sha256').update('right').digest('hex') };
        const r = tokenClientCredentials(`Basic ${Buffer.from('c1:%E0%A4%A').toString('base64')}`, {});
        expect(r.ok && r.clientId).toBe('c1');
        expect(r.ok && clientAuthFails(client, r.clientSecret)).toBe(true);
    });

    it('a secret read from Basic is checked like one from the body', () => {
        const client = { clientSecret: createHash('sha256').update('right').digest('hex') };
        const good = tokenClientCredentials(basic('c1', 'right'), {});
        const bad = tokenClientCredentials(basic('c1', 'wrong'), {});
        expect(good.ok && clientAuthFails(client, good.clientSecret)).toBe(false);
        expect(bad.ok && clientAuthFails(client, bad.clientSecret)).toBe(true);
    });
});

describe('registeredAuthMethod', () => {
    it('keeps client_secret_basic, none and client_secret_post, and gives client_secret_post for anything else', () => {
        expect(registeredAuthMethod('client_secret_basic')).toBe('client_secret_basic');
        expect(registeredAuthMethod('none')).toBe('none');
        expect(registeredAuthMethod('client_secret_post')).toBe('client_secret_post');
        expect(registeredAuthMethod('private_key_jwt')).toBe('client_secret_post');
        expect(registeredAuthMethod(undefined)).toBe('client_secret_post');
    });

    it('the metadata lists all three methods', () => {
        expect([...TOKEN_ENDPOINT_AUTH_METHODS].sort()).toEqual(['client_secret_basic', 'client_secret_post', 'none']);
    });
});
