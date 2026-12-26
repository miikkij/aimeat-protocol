/**
 * @file test/fixtures/docsign/own-anchor.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A small certificate hierarchy under one operator trust anchor, for tests that choose
 *   what each certificate of a chain says: a root the node trusts by its PEM bundle, authorities and
 *   signers issued with any of makeCertX's options, and the revocation answers served through the
 *   fetch seam from `files` (keyed by address). The EU lists are unreachable unless a test sets them,
 *   so the root is the only trust there is.
 * @structure Party · useOwnAnchor() → root, authority, signer, tsa, config, files, fetched, answers
 * @usage const w = useOwnAnchor(); const alice = w.signer(w.root, 'Alice Example');
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { afterAll, beforeAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { _setTrustListFetcher, clearTrustListCache } from '../../../src/services/docsign/internal/trust-list.js';
import { _setRevocationFetcher } from '../../../src/services/docsign/internal/revocation.js';
import { docsignDefaults } from '../../../src/config/docsign.js';
import type { AimeatConfig } from '../../../src/config.js';
import { name, newRsa, pem } from './pdf-sign.js';
import {
  crl, EKU_TIMESTAMPING, lotl, makeCertX, ocspResponse, signXml, trustedList,
  type CertOpts, type CrlForm, type ListedService, type OcspStatus,
} from './trust-fixtures.js';

export interface Party { cert: Buffer; key: KeyObject; cn: string; name: ReturnType<typeof name> }
/** makeCertX's options, and the elliptic curve of the holder's key; an RSA key without one. */
export type PartyOpts = Partial<CertOpts> & { curve?: string };

const HOST = 'http://revocation.test';

export interface OwnAnchor {
  /** The root in the operator's bundle. */
  root: Party;
  /** Addresses the certificates name, and what they answer. */
  files: Map<string, Buffer>;
  /** Every address the check fetched, in order. */
  fetched: string[];
  config(overrides?: Partial<AimeatConfig>): AimeatConfig;
  /** A bundle of other anchors: `config({ docsignTrustAnchorsPath: w.bundle(carol) })`. */
  bundle(...anchors: Party[]): string;
  /** A self-signed certificate no bundle names. */
  own(cn: string, opts?: PartyOpts): Party;
  /** A certificate under `issuer`; `answers: false` names no revocation source. A good OCSP answer is served by default. */
  issue(issuer: Party, cn: string, opts?: PartyOpts & { answers?: boolean }): Party;
  /** The same with cA true. */
  authority(issuer: Party, cn: string, opts?: PartyOpts & { answers?: boolean }): Party;
  /** The same with the timeStamping extended key usage. */
  tsa(issuer: Party, cn: string, opts?: PartyOpts & { answers?: boolean }): Party;
  /** What the OCSP address of `who` answers from now on. */
  ocsp(who: Party, issuer: Party, status?: OcspStatus): void;
  /** A signer whose certificate names a CRL in place of OCSP; `crlOf` sets what the address answers. */
  crlSigner(issuer: Party, cn: string, opts?: Partial<CertOpts>): Party;
  crlOf(who: Party, issuer: Party, revoked: Parameters<typeof crl>[2], form?: CrlForm): void;
  /** The EU lists from now on: a Finnish list with these services. With none, the lists are unreachable again. */
  listed(...services: ListedService[]): void;
}

let count = 0;
const nextSerial = (): Buffer => { count++; return Buffer.from([0x05, count >> 8, count & 0xff, 0x11]); };
const slug = (cn: string): string => encodeURIComponent(cn.toLowerCase().replace(/\s+/g, '-'));

export function useOwnAnchor(): OwnAnchor {
  const dir = mkdtempSync(join(tmpdir(), 'docsign-anchor-'));
  const bundle = join(dir, 'anchors.pem');
  const files = new Map<string, Buffer>();
  const fetched: string[] = [];
  const make = (issuer: Party | null, cn: string, { curve, ...opts }: PartyOpts): Party => {
    const k = curve ? generateKeyPairSync('ec', { namedCurve: curve }) : newRsa();
    const n = name(cn, 'Example Oy');
    const cert = makeCertX({ subject: n, issuer: issuer?.name ?? n, publicKey: k.publicKey, signer: issuer?.key ?? k.privateKey, ca: false, serial: nextSerial(), ...opts });
    return { cert, key: k.privateKey, cn, name: n };
  };
  const w: OwnAnchor = {
    root: make(null, 'Example Root', { ca: true }),
    files, fetched,
    config: (overrides = {}) => ({
      ...docsignDefaults(), docsignOnlineChecks: true, docsignTrustAnchorsPath: bundle, docsignLotlSignerSha256: [],
      docsignLotlUrl: `${HOST}/none.xml`, ...overrides,
    }) as AimeatConfig,
    bundle(...anchors) {
      const path = join(dir, `anchors-${++count}.pem`);
      writeFileSync(path, anchors.map((a) => pem(a.cert)).join(''));
      return path;
    },
    own: (cn, opts = {}) => make(null, cn, opts),
    issue(issuer, cn, { answers = true, ...opts } = {}) {
      const p = make(issuer, cn, { ...(answers ? { ocspUrl: `${HOST}/ocsp/${slug(cn)}` } : {}), ...opts });
      if (answers) w.ocsp(p, issuer);
      return p;
    },
    authority: (issuer, cn, opts = {}) => w.issue(issuer, cn, { ca: true, ...opts }),
    tsa: (issuer, cn, opts = {}) => w.issue(issuer, cn, { eku: [EKU_TIMESTAMPING], ...opts }),
    ocsp(who, issuer, status = {}) { files.set(`${HOST}/ocsp/${slug(who.cn)}`, ocspResponse(who.cert, issuer.cert, issuer.key, status)); },
    crlSigner: (issuer, cn, opts = {}) => make(issuer, cn, { crlUrl: `${HOST}/crl/${slug(cn)}`, ...opts }),
    crlOf(who, issuer, revoked, form) { files.set(`${HOST}/crl/${slug(who.cn)}`, crl(issuer.cert, issuer.key, revoked, form)); },
    listed(...services) {
      lists.clear();
      clearTrustListCache();
      if (!services.length) return;
      supervisor ??= make(null, 'Example Supervisor', {});
      const sign = (xml: string) => signXml(xml, supervisor!.key, supervisor!.cert);
      const [top, fi] = [`${HOST}/none.xml`, `${HOST}/fi.xml`];
      lists.set(top, sign(lotl(top, supervisor.cert, [{ territory: 'FI', url: fi, signer: supervisor.cert }])));
      lists.set(fi, sign(trustedList('FI', 'Example Provider', services)));
    },
  };
  const lists = new Map<string, string>();
  let supervisor: Party | null = null;
  writeFileSync(bundle, pem(w.root.cert));
  beforeAll(() => {
    _setTrustListFetcher(async (url) => {
      const xml = lists.get(url);
      if (!xml) throw new Error('no lists in this test');
      return xml;
    });
    clearTrustListCache();
    _setRevocationFetcher(async (url) => {
      fetched.push(url);
      const f = files.get(url);
      if (!f) throw new Error(`HTTP 404 from ${url}`);
      return f;
    });
  });
  afterAll(() => {
    clearTrustListCache();
    rmSync(dir, { recursive: true, force: true });
  });
  return w;
}
