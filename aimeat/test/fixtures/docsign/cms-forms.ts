/**
 * @file test/fixtures/docsign/cms-forms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Takes a CMS SignedData apart into its DER elements and puts it together in a form the
 *   test chooses: which elements follow the certificates, how many signer records there are, and what
 *   one signer record states. The records themselves are made with trust-fixtures.ts.
 * @structure der · parts · CmsParts · takeApart · putTogether · signerFields · withMessageDigest · withKeyIdSigner
 * @usage const p = takeApart(cms); const two = putTogether({ ...p, tail: [der(0x31, a, b)] });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */

/** One DER element of `tag` around `content`. */
export function der(tag: number, ...content: Buffer[]): Buffer {
  const body = Buffer.concat(content);
  const len: number[] = [];
  for (let v = body.length; v > 0; v = Math.floor(v / 256)) len.unshift(v & 0xff);
  const head = body.length < 0x80 ? [body.length] : [0x80 | len.length, ...len];
  return Buffer.concat([Buffer.from([tag, ...head]), body]);
}

/** The elements inside one constructed DER element. */
export function parts(element: Buffer): Buffer[] {
  const span = (at: number): { start: number; end: number } => {
    const first = element[at + 1]!;
    if (first < 0x80) return { start: at + 2, end: at + 2 + first };
    const n = first & 0x7f;
    let len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + element[at + 2 + i]!;
    return { start: at + 2 + n, end: at + 2 + n + len };
  };
  const out: Buffer[] = [];
  const whole = span(0);
  for (let at = whole.start; at < whole.end;) { const s = span(at); out.push(element.subarray(at, s.end)); at = s.end; }
  return out;
}

export interface CmsParts {
  /** The content type, then the SignedData's elements before the certificates. */
  contentType: Buffer;
  head: Buffer[];
  certificates: Buffer[];
  /** Every signer record. */
  signers: Buffer[];
  /** The elements after the certificates; by default one SET of the signer records. */
  tail?: Buffer[];
}

export function takeApart(cms: Buffer): CmsParts {
  const [contentType, explicit] = parts(cms);
  const items = parts(parts(explicit!)[0]!);
  const at = items.findIndex((i) => i[0] === 0xa0);
  return { contentType: contentType!, head: items.slice(0, at), certificates: parts(items[at]!), signers: parts(items.at(-1)!) };
}

export function putTogether(p: CmsParts): Buffer {
  const tail = p.tail ?? [der(0x31, ...p.signers)];
  return der(0x30, p.contentType, der(0xa0, der(0x30, ...p.head, der(0xa0, ...p.certificates), ...tail)));
}

/** A signer record's elements: version, sid, digest algorithm, [0] attributes, signature algorithm, signature, [1] attributes. */
export const signerFields = (signer: Buffer): Buffer[] => parts(signer);

const MESSAGE_DIGEST = Buffer.from('06092a864886f70d010904', 'hex');

/** The signer record with the digest it states replaced; its signature stays as it was. */
export function withMessageDigest(signer: Buffer, digest: Buffer): Buffer {
  const fields = signerFields(signer);
  const attributes = parts(fields[3]!).map((a) => (parts(a)[0]!.equals(MESSAGE_DIGEST) ? der(0x30, MESSAGE_DIGEST, der(0x31, der(0x04, digest))) : a));
  return der(0x30, ...fields.slice(0, 3), der(0xa0, ...attributes), ...fields.slice(4));
}

/** The signer record naming its certificate by subject key identifier ([0] IMPLICIT) in place of issuer and serial number. */
export function withKeyIdSigner(signer: Buffer, keyId: Buffer): Buffer {
  const fields = signerFields(signer);
  return der(0x30, fields[0]!, der(0x80, keyId), ...fields.slice(2));
}
