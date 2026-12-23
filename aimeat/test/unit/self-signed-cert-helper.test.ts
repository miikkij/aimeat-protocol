/**
 * @file test/unit/self-signed-cert-helper.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The test certificate of test/helpers/self-signed-cert.ts is readable for every serial
 *   number. DER allows a leading zero byte in an INTEGER only before a byte with its high bit set, so a
 *   random serial that started with a zero byte gave a certificate OpenSSL refuses, about once in 512.
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { X509Certificate } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { selfSignedCertificate } from '../helpers/self-signed-cert.js';

describe('selfSignedCertificate', () => {
  it.each([
    ['a leading zero byte', '0001020304050607'],
    ['a zero byte before a high bit', '0081020304050607'],
    ['a high bit first', '8101020304050607'],
    ['only zero bytes', '0000000000000000'],
  ])('is readable when its serial has %s', (_what, serial) => {
    const cert = new X509Certificate(selfSignedCertificate({ serial: Buffer.from(serial, 'hex') }).certPem);
    expect(BigInt(`0x${cert.serialNumber}`)).toBe(BigInt(`0x${serial}`));
  });
});
