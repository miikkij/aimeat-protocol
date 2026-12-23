/**
 * @file test/helpers/self-signed-cert.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A self-signed X.509 certificate and its RSA key, made with node:crypto alone, for tests
 *   that need a certificate file (the Entra client assertion in services/email/entra-app-token.ts).
 *   node:crypto parses certificates but does not issue them, and no test should depend on an openssl
 *   binary or commit a private key, so the DER is assembled here: a TBSCertificate with a common name,
 *   a validity window and the key's SubjectPublicKeyInfo, signed with sha256WithRSAEncryption.
 * @structure selfSignedCertificate({ commonName?, days?, serial? }) -> { keyPem, certPem, pem, certDer }
 * @usage
 *   const { pem } = selfSignedCertificate();   // key and certificate in one PEM, as the node reads it
 * @version-history
 *   v1.0.1 — 2026-12-24 — A random serial that starts with a zero byte is written in its shortest form;
 *     the certificate was unreadable then, about once in 512.
 *   v1.0.0 — 2026-12-09 — Initial, for the Microsoft Graph mail transport's tests.
 */
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';

function len(n: number): Buffer {
    if (n < 0x80) return Buffer.from([n]);
    const bytes: number[] = [];
    for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag: number, content: Buffer): Buffer => Buffer.concat([Buffer.from([tag]), len(content.length), content]);
const seq = (...items: Buffer[]): Buffer => tlv(0x30, Buffer.concat(items));
const set = (...items: Buffer[]): Buffer => tlv(0x31, Buffer.concat(items));
const nul = (): Buffer => Buffer.from([0x05, 0x00]);
function int(value: Buffer): Buffer {
    // A positive INTEGER in its shortest form, which DER requires: no leading zero bytes, except the one
    // that keeps the number positive when the high bit is set.
    let from = 0;
    while (from < value.length - 1 && value[from] === 0) from++;
    const short = value.subarray(from);
    return tlv(0x02, short[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), short]) : short);
}
function oid(dotted: string): Buffer {
    const parts = dotted.split('.').map(Number);
    const out: number[] = [40 * parts[0]! + parts[1]!];
    for (const p of parts.slice(2)) {
        const stack: number[] = [p & 0x7f];
        for (let v = p >> 7; v > 0; v >>= 7) stack.unshift((v & 0x7f) | 0x80);
        out.push(...stack);
    }
    return tlv(0x06, Buffer.from(out));
}
const utf8 = (s: string): Buffer => tlv(0x0c, Buffer.from(s, 'utf8'));
function utcTime(d: Date): Buffer {
    const p = (n: number) => String(n).padStart(2, '0');
    const s = `${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
    return tlv(0x17, Buffer.from(s, 'ascii'));
}
const bitString = (b: Buffer): Buffer => tlv(0x03, Buffer.concat([Buffer.from([0]), b]));
const explicit0 = (inner: Buffer): Buffer => tlv(0xa0, inner);
const pemOf = (label: string, der: Buffer): string =>
    `-----BEGIN ${label}-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----\n`;

export interface SelfSigned {
    keyPem: string;
    certPem: string;
    /** The key and the certificate in one PEM, as AIMEAT_EMAIL_ENTRA_CERTIFICATE_PATH names. */
    pem: string;
    certDer: Buffer;
}

export function selfSignedCertificate(opts: { commonName?: string; days?: number; serial?: Buffer } = {}): SelfSigned {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const name = seq(set(seq(oid('2.5.4.3'), utf8(opts.commonName ?? 'aimeat-test'))));
    const sha256WithRsa = seq(oid('1.2.840.113549.1.1.11'), nul());
    const now = Date.now();
    const tbs = seq(
        explicit0(int(Buffer.from([2]))),                 // version 3
        int(opts.serial ?? randomBytes(8)),               // serial
        sha256WithRsa,
        name,
        seq(utcTime(new Date(now - 60_000)), utcTime(new Date(now + (opts.days ?? 30) * 86_400_000))),
        name,
        publicKey.export({ type: 'spki', format: 'der' }),
    );
    const certDer = seq(tbs, sha256WithRsa, bitString(sign('sha256', tbs, privateKey)));
    const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    const certPem = pemOf('CERTIFICATE', certDer);
    return { keyPem, certPem, pem: keyPem + certPem, certDer };
}
