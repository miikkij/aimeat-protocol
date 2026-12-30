/**
 * @file src/services/email/entra-app-token.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app-only access token from Microsoft Entra ID (OAuth 2.0 client credentials,
 *   RFC 6749 section 4.4) for the node's own mail: no person signs in, the app registration does.
 *   The app proves itself with a client secret or with a certificate (a client assertion, RFC 7523,
 *   signed here with node:crypto). The token is kept until shortly before it expires and fetched
 *   again then; two sends that need a token at the same moment share one request.
 *
 *   ONE SOURCE PER SCOPE. The scope names the API the token is for: the Graph transport asks for
 *   `<graph url>/.default`. An SMTP XOAUTH2 transport would ask for
 *   `https://outlook.office365.com/.default` from the same credential and hand getToken() to the
 *   mail library's provisionCallback; nothing in this file is specific to Graph.
 *
 *   ERRORS SAY WHICH SETTING IS WRONG. Entra answers a refused request with an AADSTS code. A wrong or
 *   expired secret, an unknown app, an unknown tenant and a refused certificate each get their own
 *   code (ENTRA_*) and a sentence that names the setting to check, so the admin Email page can say it
 *   without the node log. The secret, the assertion and the token never appear in a message or a log.
 * @structure
 *   - DEFAULT_ENTRA_AUTHORITY, EntraAppCredential, EntraCertificate
 *   - loadEntraCertificate(path) -- the PEM file: private key and certificate, checked to match
 *   - clientAssertion(...)       -- the signed JWT that stands for the certificate
 *   - entraTokenSource(cred, scope) -- getToken({ renew }) with the cache and the shared request
 * @usage
 *   const source = entraTokenSource({ tenantId, clientId, clientSecret }, 'https://graph.microsoft.com/.default');
 *   const token = await source.getToken();
 * @version-history
 *   v1.1.1 — 2026-12-30 — Entra's expires_in is ten years at most (utils/expiry.ts; security review portion 98).
 *   v1.1.0 — 2026-12-10 — The client assertion follows Microsoft's documented header: alg PS256 and the
 *     x5t#S256 thumbprint only. The SHA-1 thumbprint (x5t) is no longer computed or sent (CodeQL
 *     js/weak-cryptographic-algorithm).
 *   v1.0.0 — 2026-12-09 — Initial, for the Microsoft Graph mail transport.
 */
import { constants, createHash, createPrivateKey, randomUUID, sign, X509Certificate, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { safeFetch } from '../../utils/url-validator.js';
import { readJson } from '../../utils/read-capped.js';
import { logger } from '../../utils/logger.js';
import { secondsFrom } from '../../utils/expiry.js';
import { MailTransportError } from './transport-health.js';
import { isValidClientId, isValidTenantId } from '../../config/smtp.js';

/** Entra ID's public-cloud sign-in host. A national cloud has its own (AIMEAT_EMAIL_ENTRA_AUTHORITY). */
export const DEFAULT_ENTRA_AUTHORITY = 'https://login.microsoftonline.com';

/** A token is fetched again this long before it expires, or at half its life when that is shorter. */
const RENEW_BEFORE_MS = 5 * 60_000;
const TOKEN_TIMEOUT_MS = 15_000;
/** A token answer is a few kilobytes; anything far larger is not Entra's. */
const TOKEN_ANSWER_MAX_BYTES = 64 * 1024;

/** The certificate an app registration was given, read from its PEM file. */
export interface EntraCertificate {
  key: KeyObject;
  /** base64url SHA-256 of the certificate (the JWT header's x5t#S256). */
  x5tS256: string;
}

export interface EntraAppCredential {
  tenantId: string;
  clientId: string;
  clientSecret?: string | null;
  certificate?: EntraCertificate | null;
  /** Origin of the sign-in host; DEFAULT_ENTRA_AUTHORITY when absent. */
  authority?: string;
}

export interface EntraTokenSource {
  readonly scope: string;
  /** A token valid for at least a short while. `renew` fetches a new one even when the kept one looks valid. */
  getToken(opts?: { renew?: boolean }): Promise<string>;
}

const b64url = (buf: Buffer): string => buf.toString('base64url');

/**
 * Read the certificate file: one PEM with the private key and the certificate (the order does not
 * matter, an unencrypted key). Refuses a file whose key does not belong to its certificate, because
 * Entra would refuse every token request made with it and say only that the assertion is invalid.
 */
export function loadEntraCertificate(path: string): EntraCertificate {
  let pem: string;
  try {
    pem = readFileSync(path, 'utf8');
  } catch (err) {
    throw new MailTransportError('ENTRA_CERTIFICATE_UNREADABLE',
      `The certificate file named by AIMEAT_EMAIL_ENTRA_CERTIFICATE_PATH could not be read (${(err as NodeJS.ErrnoException).code ?? 'error'}). `
      + 'Check the path and that the node\'s user may read the file.');
  }
  const keyBlock = pem.match(/-----BEGIN (?:RSA |EC )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA |EC )?PRIVATE KEY-----/);
  const certBlock = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
  if (!keyBlock || !certBlock) {
    throw new MailTransportError('ENTRA_CERTIFICATE_UNREADABLE',
      `The certificate file must hold both the private key and the certificate in PEM form; it has ${keyBlock ? 'no certificate' : 'no unencrypted private key'}. `
      + 'An encrypted key is not read: export it without a password and protect the file with its permissions.');
  }
  let key: KeyObject;
  let cert: X509Certificate;
  try {
    key = createPrivateKey(keyBlock[0]);
    cert = new X509Certificate(certBlock[0]);
  } catch (err) {
    throw new MailTransportError('ENTRA_CERTIFICATE_UNREADABLE',
      `The certificate file could not be parsed: ${(err as Error).message}`);
  }
  if (key.asymmetricKeyType !== 'rsa') {
    throw new MailTransportError('ENTRA_CERTIFICATE_UNREADABLE',
      'The certificate\'s key must be an RSA key: Entra ID signs client assertions with RS256.');
  }
  if (!cert.checkPrivateKey(key)) {
    throw new MailTransportError('ENTRA_CERTIFICATE_UNREADABLE',
      'The private key in the certificate file does not belong to the certificate in it.');
  }
  if (Date.parse(cert.validTo) < Date.now()) {
    // Read anyway: Entra says the same thing at the first token request, and the operator may be
    // in the middle of replacing it. The log line names the date.
    logger.warn(`Entra certificate expired on ${cert.validTo}; token requests will be refused until it is replaced`);
  }
  return { key, x5tS256: b64url(createHash('sha256').update(cert.raw).digest()) };
}

/**
 * The signed JWT that proves the app holds the certificate's key (Entra "certificate credentials").
 * The header is the one Microsoft documents: alg PS256 (RSASSA-PSS with SHA-256, salt of the hash
 * length, RFC 7518 section 3.5) and the SHA-256 thumbprint x5t#S256. The SHA-1 thumbprint (x5t) is
 * not sent.
 */
export function clientAssertion(clientId: string, tokenUrl: string, cert: EntraCertificate, nowMs = Date.now()): string {
  const now = Math.floor(nowMs / 1000);
  const header = { alg: 'PS256', typ: 'JWT', 'x5t#S256': cert.x5tS256 };
  const claims = { aud: tokenUrl, iss: clientId, sub: clientId, jti: randomUUID(), nbf: now, iat: now, exp: now + 600 };
  const input = `${b64url(Buffer.from(JSON.stringify(header)))}.${b64url(Buffer.from(JSON.stringify(claims)))}`;
  const signature = sign('sha256', Buffer.from(input), { key: cert.key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 });
  return `${input}.${b64url(signature)}`;
}

/** The ENTRA_* code and sentence for a refused token request, from Entra's own error body. */
function refusal(status: number, body: { error?: unknown; error_description?: unknown; error_codes?: unknown }): MailTransportError {
  const desc = typeof body.error_description === 'string' ? body.error_description : '';
  const codes = Array.isArray(body.error_codes) ? body.error_codes.map(Number) : [];
  const aadsts = codes.length ? codes[0] : Number(desc.match(/AADSTS(\d+)/)?.[1] ?? NaN);
  const said = `Entra ID answered ${status}${Number.isFinite(aadsts) ? ` with AADSTS${aadsts}` : ''}.`;
  const has = (...c: number[]) => c.includes(aadsts);
  if (has(7000222)) return new MailTransportError('ENTRA_SECRET_EXPIRED',
    `${said} The client secret has expired. Make a new one for the app registration and set AIMEAT_EMAIL_ENTRA_CLIENT_SECRET.`, status);
  if (has(7000215, 7000216)) return new MailTransportError('ENTRA_CREDENTIAL_REJECTED',
    `${said} The client secret is wrong: AIMEAT_EMAIL_ENTRA_CLIENT_SECRET must be the secret's value, not its id.`, status);
  if (has(700027, 700024, 700023, 7000274, 7000277, 7000112)) return new MailTransportError('ENTRA_CREDENTIAL_REJECTED',
    `${said} The certificate was refused: upload the certificate (its public part) to the app registration, or check that the file is the one uploaded.`, status);
  if (has(700016)) return new MailTransportError('ENTRA_CREDENTIAL_REJECTED',
    `${said} No app with this client id exists in this tenant. Check AIMEAT_EMAIL_ENTRA_CLIENT_ID and AIMEAT_EMAIL_ENTRA_TENANT_ID.`, status);
  if (has(90002, 900023, 90014)) return new MailTransportError('ENTRA_TENANT_UNKNOWN',
    `${said} The tenant was not found. Check AIMEAT_EMAIL_ENTRA_TENANT_ID: the directory (tenant) id of the organisation that owns the mailbox.`, status);
  if (has(70011, 1002012) || body.error === 'invalid_scope') return new MailTransportError('ENTRA_SCOPE_REJECTED',
    `${said} The scope was refused. Check AIMEAT_EMAIL_GRAPH_URL: it names the API the token is for.`, status);
  if (body.error === 'invalid_client' || body.error === 'unauthorized_client') return new MailTransportError('ENTRA_CREDENTIAL_REJECTED',
    `${said} The app's credential was refused. Check the client id, the secret or the certificate.`, status);
  return new MailTransportError('ENTRA_TOKEN_UNAVAILABLE',
    `${said} No token was issued${desc ? `: ${desc.split(/\r?\n/)[0]!.slice(0, 240)}` : '.'}`, status);
}

/**
 * The token source for one credential and one scope. Pass `fetchImpl` only in tests; the node uses
 * safeFetch, which lets an authority the operator named (a national cloud, a test server) through.
 */
export function entraTokenSource(
  cred: EntraAppCredential, scope: string,
  deps: { now?: () => number; fetchImpl?: typeof safeFetch } = {},
): EntraTokenSource {
  if (!isValidTenantId(cred.tenantId)) {
    throw new MailTransportError('ENTRA_TENANT_UNKNOWN',
      'AIMEAT_EMAIL_ENTRA_TENANT_ID must be the directory (tenant) id or a domain of the tenant; "common" and "organizations" cannot issue an app-only token.');
  }
  if (!isValidClientId(cred.clientId)) {
    throw new MailTransportError('ENTRA_CREDENTIAL_REJECTED', 'AIMEAT_EMAIL_ENTRA_CLIENT_ID must be the application (client) id, a GUID.');
  }
  if (!cred.clientSecret && !cred.certificate) {
    throw new MailTransportError('ENTRA_CREDENTIAL_REJECTED',
      'Neither AIMEAT_EMAIL_ENTRA_CLIENT_SECRET nor AIMEAT_EMAIL_ENTRA_CERTIFICATE_PATH is set: the app has nothing to prove itself with.');
  }
  const now = deps.now ?? Date.now;
  const doFetch = deps.fetchImpl ?? safeFetch;
  const authority = (cred.authority || DEFAULT_ENTRA_AUTHORITY).replace(/\/+$/, '');
  const tokenUrl = `${authority}/${encodeURIComponent(cred.tenantId)}/oauth2/v2.0/token`;
  // The default host goes through the SSRF guard as any public host does. A host the operator named
  // may be private on purpose (a test server, a proxy in front of a national cloud).
  const allowOrigins = authority === DEFAULT_ENTRA_AUTHORITY ? undefined : [new URL(authority).origin];

  let kept: { token: string; renewAt: number } | null = null;
  let pending: Promise<string> | null = null;

  async function request(): Promise<string> {
    const form = new URLSearchParams({ client_id: cred.clientId, scope, grant_type: 'client_credentials' });
    // The certificate wins when both are set: it is the stronger proof and it does not expire in two years.
    if (cred.certificate) {
      form.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
      form.set('client_assertion', clientAssertion(cred.clientId, tokenUrl, cred.certificate, now()));
    } else {
      form.set('client_secret', cred.clientSecret!);
    }
    let res: Response;
    try {
      res = await doFetch(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: form.toString(),
        signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
        ...(allowOrigins ? { allowOrigins } : {}),
      });
    } catch (err) {
      throw new MailTransportError('ENTRA_UNREACHABLE',
        `Entra ID could not be reached at ${new URL(authority).host}: ${(err as Error).message}. Outbound HTTPS to it must be open.`);
    }
    let body: Record<string, unknown>;
    try {
      body = await readJson(res, TOKEN_ANSWER_MAX_BYTES) as Record<string, unknown>;
    } catch (err) {
      // A body that is not JSON: a refusal is still told by its status, a success without a token is not one.
      if (!res.ok) throw refusal(res.status, {});
      throw new MailTransportError('ENTRA_TOKEN_UNAVAILABLE', `Entra ID answered ${res.status} with a body that is not JSON (${(err as Error).message}).`, res.status);
    }
    if (!res.ok) {
      const e = refusal(res.status, body);
      logger.warn(`Entra token request refused: ${e.code}`, { status: res.status });
      throw e;
    }
    const token = typeof body.access_token === 'string' ? body.access_token : '';
    // Entra gives the number as text on some endpoints. An hour when it gives none, or zero.
    const lifeMs = (secondsFrom(Number(body.expires_in)) || 3600) * 1000;
    if (!token) throw new MailTransportError('ENTRA_TOKEN_UNAVAILABLE', 'Entra ID answered without an access token.', res.status);
    kept = { token, renewAt: now() + lifeMs - Math.min(RENEW_BEFORE_MS, lifeMs / 2) };
    return token;
  }

  return {
    scope,
    async getToken(opts = {}) {
      if (!opts.renew && kept && now() < kept.renewAt) return kept.token;
      if (opts.renew) kept = null;
      // One request at a time: the sends waiting for a token share it.
      pending ??= request().finally(() => { pending = null; });
      return pending;
    },
  };
}
