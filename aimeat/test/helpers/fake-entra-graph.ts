/**
 * @file test/helpers/fake-entra-graph.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One local HTTP server that plays Entra ID's token endpoint and Microsoft Graph's sendMail
 *   for the node's Graph mail transport (services/email/internal/graph-transport.ts), so a test drives the real
 *   transport over real HTTP. The node reaches it through AIMEAT_EMAIL_ENTRA_AUTHORITY and
 *   AIMEAT_EMAIL_GRAPH_URL, the settings a national cloud uses.
 *
 *   It checks what Entra and Graph check: the client secret, or the client assertion's signature
 *   against the uploaded certificate, its thumbprint, audience, issuer and expiry; the bearer token on
 *   every send. It records what arrived (the token forms, each message's MIME decoded) and can be told
 *   to answer differently: a queue of Graph answers, a token refused, a token revoked, a slow token.
 * @structure startFakeEntraGraph({ clientSecret?, certificate? }) -> FakeEntraGraph
 * @usage
 *   const fake = await startFakeEntraGraph({ clientSecret: 's3cret' });
 *   // AIMEAT_EMAIL_ENTRA_AUTHORITY = AIMEAT_EMAIL_GRAPH_URL = fake.url
 *   fake.graphAnswers.push({ status: 403, body: { error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } } });
 *   await fake.close();
 * @version-history
 *   v1.2.0 — 2026-12-26 — tokenDelayMs: the token endpoint answers late, as a slow Entra does.
 *   v1.1.0 — 2026-12-10 — The client assertion is checked as Entra documents it: alg PS256 with the
 *     x5t#S256 thumbprint, the signature verified with PSS padding.
 *   v1.0.0 — 2026-12-09 — Initial.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { constants, createHash, verify, type X509Certificate } from 'node:crypto';
import type { AddressInfo } from 'node:net';

export interface FakeSend {
    mailbox: string;
    authorization: string;
    contentType: string;
    /** The message as Graph received it, decoded from base64. */
    mime: string;
}

export interface FakeEntraGraph {
    /** Origin of the server: the authority and the Graph host both. */
    url: string;
    tokenRequests: Array<{ tenant: string; form: URLSearchParams }>;
    sends: FakeSend[];
    /** Tokens issued, oldest first. */
    issued: string[];
    /** Tokens Graph refuses from now on with 401 (as if Entra revoked them). */
    revoked: Set<string>;
    /** Answers Graph gives to the next sends, in order; empty: 202 for a valid token. */
    graphAnswers: Array<{ status: number; body?: unknown }>;
    /** When set, the token endpoint answers this instead of issuing a token. */
    tokenRefusal: { status: number; body: unknown } | null;
    /** Milliseconds the token endpoint waits before it answers, as a slow Entra does. */
    tokenDelayMs: number;
    /** Seconds a token lives. */
    expiresIn: number;
    close(): Promise<void>;
}

const b64urlJson = (part: string): Record<string, unknown> => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

function readBody(req: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

function json(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

const refusal = (code: number, error: string, text: string) => ({
    error, error_description: `AADSTS${code}: ${text}\r\nTrace ID: 00000000`, error_codes: [code],
});

export async function startFakeEntraGraph(opts: { clientSecret?: string; certificate?: X509Certificate } = {}): Promise<FakeEntraGraph> {
    let seq = 0;
    const fake: Omit<FakeEntraGraph, 'url' | 'close'> = {
        tokenRequests: [], sends: [], issued: [], revoked: new Set(), graphAnswers: [], tokenRefusal: null, tokenDelayMs: 0, expiresIn: 3599,
    };
    let origin = '';

    /** Why Entra would refuse this client assertion, or null when it is good. */
    function assertionProblem(jwt: string, tokenUrl: string, clientId: string): string | null {
        const cert = opts.certificate;
        if (!cert) return 'no certificate uploaded';
        const [h, p, s] = jwt.split('.');
        if (!h || !p || !s) return 'not a JWT';
        const header = b64urlJson(h);
        const claims = b64urlJson(p);
        // Entra's certificate-credentials page: alg PS256 (RSASSA-PSS), thumbprint x5t#S256.
        if (header.alg !== 'PS256') return `alg ${String(header.alg)}`;
        if (header['x5t#S256'] !== createHash('sha256').update(cert.raw).digest('base64url')) return 'x5t#S256 does not match the certificate';
        const pss = { key: cert.publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 };
        if (!verify('sha256', Buffer.from(`${h}.${p}`), pss, Buffer.from(s, 'base64url'))) return 'signature';
        if (claims.aud !== tokenUrl) return `aud ${String(claims.aud)}`;
        if (claims.iss !== clientId || claims.sub !== clientId) return 'iss or sub';
        if (typeof claims.exp !== 'number' || claims.exp * 1000 < Date.now()) return 'expired';
        return null;
    }

    const server = createServer(async (req, res) => {
        const url = new URL(req.url ?? '/', origin);
        const body = await readBody(req);
        const token = url.pathname.match(/^\/([^/]+)\/oauth2\/v2\.0\/token$/);
        if (req.method === 'POST' && token) {
            const tenant = decodeURIComponent(token[1]!);
            const form = new URLSearchParams(body);
            fake.tokenRequests.push({ tenant, form });
            if (fake.tokenDelayMs) await new Promise(r => setTimeout(r, fake.tokenDelayMs));
            if (fake.tokenRefusal) return json(res, fake.tokenRefusal.status, fake.tokenRefusal.body);
            if (form.get('grant_type') !== 'client_credentials') return json(res, 400, refusal(900144, 'invalid_request', 'grant_type'));
            const clientId = form.get('client_id') ?? '';
            const assertion = form.get('client_assertion');
            if (assertion) {
                const why = assertionProblem(assertion, `${origin}/${token[1]}/oauth2/v2.0/token`, clientId);
                if (why) return json(res, 401, refusal(700027, 'invalid_client', `Client assertion failed signature validation (${why}).`));
            } else if (form.get('client_secret') !== opts.clientSecret) {
                return json(res, 401, refusal(7000215, 'invalid_client', 'Invalid client secret provided.'));
            }
            const issued = `tok-${++seq}`;
            fake.issued.push(issued);
            return json(res, 200, { token_type: 'Bearer', expires_in: fake.expiresIn, access_token: issued });
        }
        const send = url.pathname.match(/^\/v1\.0\/users\/([^/]+)\/sendMail$/);
        if (req.method === 'POST' && send) {
            const authorization = String(req.headers.authorization ?? '');
            const bearer = authorization.replace(/^Bearer /, '');
            fake.sends.push({
                mailbox: decodeURIComponent(send[1]!), authorization,
                contentType: String(req.headers['content-type'] ?? ''), mime: Buffer.from(body, 'base64').toString('utf8'),
            });
            const queued = fake.graphAnswers.shift();
            if (queued) return queued.body === undefined ? (res.writeHead(queued.status), res.end()) : json(res, queued.status, queued.body);
            if (!fake.issued.includes(bearer) || fake.revoked.has(bearer)) {
                return json(res, 401, { error: { code: 'InvalidAuthenticationToken', message: 'Access token validation failure.' } });
            }
            res.writeHead(202);
            return res.end();
        }
        json(res, 404, { error: { code: 'NotFound', message: `${req.method} ${url.pathname}` } });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return Object.assign(fake, {
        url: origin,
        close: () => new Promise<void>(resolve => server.close(() => resolve())),
    });
}
