/**
 * @file test/unit/graph-mail-transport.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's Microsoft Graph mail transport against a fake Entra ID and a fake Graph over
 *   real HTTP (test/helpers/fake-entra-graph.ts): the app-only token by client secret and by
 *   certificate, its cache and its renewal, the MIME message Graph receives with every header kept,
 *   the 401 retry with a new token, the GRAPH_* and ENTRA_* codes that tell a wrong credential from a
 *   missing right to the mailbox, the size limit, and the email service and config wired to it.
 * @version-history
 *   v1.0.0 — 2026-12-09 — Initial, with the Graph transport.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTransport } from 'nodemailer';
import { X509Certificate, createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeEntraGraph, type FakeEntraGraph } from '../helpers/fake-entra-graph.js';
import { selfSignedCertificate } from '../helpers/self-signed-cert.js';
import { entraTokenSource, loadEntraCertificate } from '../../src/services/email/entra-app-token.js';
import { graphScope, graphTransport, GRAPH_MAX_REQUEST_BYTES } from '../../src/services/email/internal/graph-transport.js';
import { createNodeTransport, graphSettingsMissing, nodeFromAddress, mailTransportStatus } from '../../src/services/email/node-transport.js';
import { mailTransportHealth, resetMailTransportHealth } from '../../src/services/email/transport-health.js';
import { createEmailService } from '../../src/services/email.js';
import { smtpDefaults } from '../../src/config/smtp.js';
import { sealedKeysFromEnv } from '../../src/services/config/sealing.js';
import type { AimeatConfig } from '../../src/config.js';

const TENANT = '11111111-2222-3333-4444-555555555555';
const CLIENT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const SECRET = 'the-client-secret';
const MAILBOX = 'notifications@example.test';

let fake: FakeEntraGraph;
const cert = selfSignedCertificate();
let dir: string;

beforeAll(async () => {
    fake = await startFakeEntraGraph({ clientSecret: SECRET, certificate: new X509Certificate(cert.certPem) });
    dir = mkdtempSync(join(tmpdir(), 'aimeat-graph-'));
});
afterAll(async () => { await fake.close(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => {
    fake.tokenRequests.length = 0; fake.sends.length = 0; fake.graphAnswers.length = 0;
    fake.tokenRefusal = null; fake.expiresIn = 3599; fake.revoked.clear();
    resetMailTransportHealth();
});

function secretSource(now?: () => number) {
    return entraTokenSource({ tenantId: TENANT, clientId: CLIENT, clientSecret: SECRET, authority: fake.url }, graphScope(fake.url), now ? { now } : {});
}
function transporter(tokenSource = secretSource()) {
    return createTransport(graphTransport({ mailbox: MAILBOX, graphUrl: fake.url, tokenSource }));
}
const mail = (extra: Record<string, unknown> = {}) => ({
    from: `AIMEAT <${MAILBOX}>`, to: 'alice@example.test', subject: 'Hello from the node', text: 'plain', html: '<p>html</p>', ...extra,
});

describe('the app-only token', () => {
    it('asks Entra with client credentials, the secret and the Graph scope', async () => {
        const token = await secretSource().getToken();
        expect(token).toBe(fake.issued.at(-1));
        const { tenant, form } = fake.tokenRequests[0]!;
        expect(tenant).toBe(TENANT);
        expect(form.get('grant_type')).toBe('client_credentials');
        expect(form.get('client_id')).toBe(CLIENT);
        expect(form.get('client_secret')).toBe(SECRET);
        expect(form.get('scope')).toBe(`${fake.url}/.default`);
        expect(form.has('client_assertion')).toBe(false);
    });

    it('keeps the token, shares one request between callers, and renews it before it expires', async () => {
        let now = 1_000_000;
        fake.expiresIn = 600;
        const source = secretSource(() => now);
        const [a, b] = await Promise.all([source.getToken(), source.getToken()]);
        expect(a).toBe(b);
        expect(fake.tokenRequests).toHaveLength(1);
        now += 200_000;                       // 200 s of 600: still kept
        expect(await source.getToken()).toBe(a);
        expect(fake.tokenRequests).toHaveLength(1);
        now += 150_000;                       // 350 s: inside the last 300 s, renewed
        const c = await source.getToken();
        expect(c).not.toBe(a);
        expect(fake.tokenRequests).toHaveLength(2);
    });

    it('proves itself with a certificate: a signed client assertion and no secret', async () => {
        const path = join(dir, 'app.pem');
        writeFileSync(path, cert.pem);
        const source = entraTokenSource({ tenantId: TENANT, clientId: CLIENT, certificate: loadEntraCertificate(path), authority: fake.url }, graphScope(fake.url));
        const token = await source.getToken();
        expect(token).toBe(fake.issued.at(-1));
        const form = fake.tokenRequests[0]!.form;
        expect(form.has('client_secret')).toBe(false);
        expect(form.get('client_assertion_type')).toBe('urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
        const header = JSON.parse(Buffer.from(form.get('client_assertion')!.split('.')[0]!, 'base64url').toString());
        // Microsoft's documented header: PS256 and the SHA-256 thumbprint, no SHA-1 thumbprint (x5t).
        expect(header).toEqual({ alg: 'PS256', typ: 'JWT', 'x5t#S256': createHash('sha256').update(cert.certDer).digest('base64url') });
    });

    it('refuses a certificate file whose key is not the certificate\'s', () => {
        const other = selfSignedCertificate();
        const path = join(dir, 'mismatch.pem');
        writeFileSync(path, cert.keyPem + other.certPem);
        expect(() => loadEntraCertificate(path)).toThrow(expect.objectContaining({ code: 'ENTRA_CERTIFICATE_UNREADABLE' }));
        expect(() => loadEntraCertificate(join(dir, 'missing.pem'))).toThrow(expect.objectContaining({ code: 'ENTRA_CERTIFICATE_UNREADABLE' }));
    });

    it('names what Entra refused: a wrong secret, an expired secret, an unknown tenant', async () => {
        const wrong = entraTokenSource({ tenantId: TENANT, clientId: CLIENT, clientSecret: 'nope', authority: fake.url }, graphScope(fake.url));
        await expect(wrong.getToken()).rejects.toMatchObject({ code: 'ENTRA_CREDENTIAL_REJECTED', status: 401 });
        fake.tokenRefusal = { status: 401, body: { error: 'invalid_client', error_description: 'AADSTS7000222: The provided client secret keys are expired.', error_codes: [7000222] } };
        await expect(secretSource().getToken()).rejects.toMatchObject({ code: 'ENTRA_SECRET_EXPIRED' });
        fake.tokenRefusal = { status: 400, body: { error: 'invalid_request', error_description: 'AADSTS90002: Tenant not found.', error_codes: [90002] } };
        await expect(secretSource().getToken()).rejects.toMatchObject({ code: 'ENTRA_TENANT_UNKNOWN' });
    });

    it('refuses a tenant that cannot issue an app-only token, and a client id that is not a GUID', () => {
        expect(() => entraTokenSource({ tenantId: 'common', clientId: CLIENT, clientSecret: SECRET }, 'x')).toThrow(expect.objectContaining({ code: 'ENTRA_TENANT_UNKNOWN' }));
        expect(() => entraTokenSource({ tenantId: TENANT, clientId: 'my-app', clientSecret: SECRET }, 'x')).toThrow(expect.objectContaining({ code: 'ENTRA_CREDENTIAL_REJECTED' }));
    });
});

describe('the Graph transport', () => {
    it('posts the whole message as base64 MIME to the mailbox, with every header kept', async () => {
        await transporter().sendMail(mail({
            bcc: 'carol@example.test',
            headers: { 'List-Unsubscribe': '<https://node.example/u?t=1>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', 'AI-Disclosure': 'ai-generated' },
        }));
        expect(fake.sends).toHaveLength(1);
        const s = fake.sends[0]!;
        expect(s.mailbox).toBe(MAILBOX);
        expect(s.contentType).toBe('text/plain');
        expect(s.authorization).toBe(`Bearer ${fake.issued.at(-1)}`);
        expect(s.mime).toMatch(/^Subject: Hello from the node$/m);
        expect(s.mime).toMatch(/^To: alice@example\.test$/m);
        expect(s.mime).toMatch(/^Bcc: carol@example\.test$/m);
        expect(s.mime).toMatch(/^From: AIMEAT <notifications@example\.test>$/m);
        // The JSON form of Graph would drop these; the MIME form keeps them.
        expect(s.mime).toMatch(/^List-Unsubscribe: <https:\/\/node\.example\/u\?t=1>$/m);
        expect(s.mime).toMatch(/^List-Unsubscribe-Post: List-Unsubscribe=One-Click$/m);
        // The mail library writes this header's name as Ai-Disclosure on every transport; names are case-insensitive.
        expect(s.mime).toMatch(/^AI-Disclosure: ai-generated$/im);
    });

    it('uses one token for many sends', async () => {
        const t = transporter();
        await t.sendMail(mail());
        await t.sendMail(mail());
        expect(fake.tokenRequests).toHaveLength(1);
        expect(fake.sends).toHaveLength(2);
    });

    it('fetches a new token once when Graph refuses the kept one, and the message goes', async () => {
        const t = transporter();
        await t.sendMail(mail());
        fake.revoked.add(fake.issued.at(-1)!);
        await t.sendMail(mail());
        expect(fake.tokenRequests).toHaveLength(2);
        expect(fake.sends).toHaveLength(3);   // one, the refused one, the retry
    });

    it('a second 401 is GRAPH_TOKEN_REJECTED: the app is not one Graph accepts', async () => {
        const unauth = { status: 401, body: { error: { code: 'InvalidAuthenticationToken', message: 'Access token validation failure.' } } };
        fake.graphAnswers.push(unauth, unauth);
        await expect(transporter().sendMail(mail())).rejects.toMatchObject({ code: 'GRAPH_TOKEN_REJECTED', status: 401 });
        expect(fake.tokenRequests).toHaveLength(2);
    });

    it('403 is GRAPH_MAILBOX_FORBIDDEN and 404 GRAPH_MAILBOX_NOT_FOUND, with Graph\'s own code in the message', async () => {
        fake.graphAnswers.push({ status: 403, body: { error: { code: 'ErrorAccessDenied', message: 'Access is denied. Check credentials and try again.' } } });
        const forbidden = transporter().sendMail(mail());
        await expect(forbidden).rejects.toMatchObject({ code: 'GRAPH_MAILBOX_FORBIDDEN', status: 403 });
        await expect(forbidden).rejects.toThrow(/ErrorAccessDenied.*Mail\.Send/);
        fake.graphAnswers.push({ status: 404, body: { error: { code: 'ErrorInvalidUser', message: 'The requested user is invalid.' } } });
        await expect(transporter().sendMail(mail())).rejects.toMatchObject({ code: 'GRAPH_MAILBOX_NOT_FOUND', status: 404 });
        fake.graphAnswers.push({ status: 429, body: { error: { code: 'ApplicationThrottled', message: 'Too many requests.' } } });
        await expect(transporter().sendMail(mail())).rejects.toMatchObject({ code: 'GRAPH_UNAVAILABLE', status: 429 });
    });

    it('a token Entra refuses fails the send with the ENTRA_* code', async () => {
        fake.tokenRefusal = { status: 401, body: { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.', error_codes: [7000215] } };
        await expect(transporter().sendMail(mail())).rejects.toMatchObject({ code: 'ENTRA_CREDENTIAL_REJECTED' });
        expect(fake.sends).toHaveLength(0);
    });

    it('refuses a message over Graph\'s 4 MB before sending anything', async () => {
        const big = Buffer.alloc(Math.ceil(GRAPH_MAX_REQUEST_BYTES * 0.8), 7);
        await expect(transporter().sendMail(mail({ attachments: [{ filename: 'big.bin', content: big }] })))
            .rejects.toMatchObject({ code: 'GRAPH_MESSAGE_TOO_LARGE' });
        expect(fake.sends).toHaveLength(0);
    });
});

/** A config for the Graph transport against the fake. */
function graphConfig(extra: Partial<AimeatConfig> = {}): AimeatConfig {
    return {
        nodeId: 'aimeat-local-001-dev', emailEnabled: true, emailTransport: 'graph',
        entraTenantId: TENANT, entraClientId: CLIENT, entraClientSecret: SECRET, entraCertificatePath: null,
        graphMailbox: MAILBOX, entraAuthority: fake.url, graphUrl: fake.url,
        smtpHost: null, smtpPort: 587, smtpFrom: 'AIMEAT <noreply@localhost>', smtpSecure: false,
        ...extra,
    } as unknown as AimeatConfig;
}

describe('the node transport and the email service', () => {
    it('sends a notification through Graph as the mailbox when the From is not set', async () => {
        const service = createEmailService(graphConfig());
        expect(service.enabled).toBe(true);
        expect(await service.sendNotification('alice@example.test', 'Your report', 'It is ready.')).toBe(true);
        expect(fake.sends).toHaveLength(1);
        expect(fake.sends[0]!.mime).toMatch(/^From: AIMEAT <notifications@example\.test>$/m);
        expect(mailTransportHealth().lastSentAt).not.toBeNull();
    });

    it('a missing setting leaves the service off and names it on the status', () => {
        const config = graphConfig({ graphMailbox: null, emailEnabled: false });
        expect(graphSettingsMissing(config)).toEqual(['AIMEAT_EMAIL_GRAPH_MAILBOX']);
        expect(createEmailService(config).enabled).toBe(false);
        const status = mailTransportStatus(config);
        expect(status.last_failure).toMatchObject({ code: 'GRAPH_NOT_CONFIGURED' });
        expect(status.last_failure!.message).toContain('AIMEAT_EMAIL_GRAPH_MAILBOX');
        expect(status.graph).toMatchObject({ credential: 'secret', missing: ['AIMEAT_EMAIL_GRAPH_MAILBOX'] });
        expect(JSON.stringify(status)).not.toContain(SECRET);
    });

    it('builds an SMTP transport when email.transport is smtp', () => {
        const { kind } = createNodeTransport(graphConfig({ emailTransport: 'smtp', smtpHost: '127.0.0.1' }));
        expect(kind).toBe('smtp');
    });

    it('keeps a From the operator chose, and uses the mailbox for the built-in one', () => {
        expect(nodeFromAddress(graphConfig())).toBe(`AIMEAT <${MAILBOX}>`);
        expect(nodeFromAddress(graphConfig({ smtpFrom: 'Team <team@example.test>' }))).toBe('Team <team@example.test>');
        expect(nodeFromAddress(graphConfig({ emailTransport: 'smtp' }))).toBe('AIMEAT <noreply@localhost>');
    });
});

describe('the settings', () => {
    const NAMES = ['AIMEAT_EMAIL_TRANSPORT', 'AIMEAT_EMAIL_ENTRA_TENANT_ID', 'AIMEAT_EMAIL_ENTRA_CLIENT_ID', 'AIMEAT_EMAIL_ENTRA_CLIENT_SECRET',
        'AIMEAT_EMAIL_ENTRA_CERTIFICATE_PATH', 'AIMEAT_EMAIL_GRAPH_MAILBOX', 'AIMEAT_SMTP_HOST'];
    function withEnv(env: Record<string, string>, fn: () => void) {
        const saved = Object.fromEntries(NAMES.map(n => [n, process.env[n]]));
        for (const n of NAMES) delete process.env[n];
        Object.assign(process.env, env);
        try { fn(); } finally {
            for (const n of NAMES) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; }
        }
    }

    it('default to smtp, and graph turns mail on only with every Graph setting', () => {
        withEnv({}, () => expect(smtpDefaults()).toMatchObject({ emailTransport: 'smtp', emailEnabled: false }));
        withEnv({ AIMEAT_EMAIL_TRANSPORT: 'graph', AIMEAT_EMAIL_ENTRA_TENANT_ID: TENANT, AIMEAT_EMAIL_ENTRA_CLIENT_ID: CLIENT, AIMEAT_EMAIL_GRAPH_MAILBOX: MAILBOX }, () => {
            expect(smtpDefaults().emailEnabled).toBe(false);
        });
        withEnv({ AIMEAT_EMAIL_TRANSPORT: 'graph', AIMEAT_EMAIL_ENTRA_TENANT_ID: TENANT, AIMEAT_EMAIL_ENTRA_CLIENT_ID: CLIENT,
            AIMEAT_EMAIL_GRAPH_MAILBOX: MAILBOX, AIMEAT_EMAIL_ENTRA_CLIENT_SECRET: SECRET }, () => {
            expect(smtpDefaults()).toMatchObject({ emailTransport: 'graph', emailEnabled: true, entraAuthority: 'https://login.microsoftonline.com', graphUrl: 'https://graph.microsoft.com' });
        });
    });

    it('sealing the Graph credential seals the tenant, the app and the mailbox, as the SMTP password seals its server', () => {
        expect(sealedKeysFromEnv('email.entra_client_secret')).toEqual(expect.arrayContaining(['email.entra_tenant_id', 'email.entra_client_id', 'email.graph_mailbox']));
        expect(sealedKeysFromEnv('email.entra_certificate_path')).toEqual(expect.arrayContaining(['email.entra_tenant_id', 'email.graph_mailbox']));
    });
});
