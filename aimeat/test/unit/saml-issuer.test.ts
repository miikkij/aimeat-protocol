/**
 * @file saml-issuer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A SAML sign-in is accepted only from the identity provider the connection names. The
 *   Responses here are signed with the connection's own key, so the signature, the Audience and the
 *   validity window hold and the issuer alone decides: an identity provider that signs for several
 *   organisations with one key is the case. Covered: a wrong issuer on an SP-initiated and on an
 *   IdP-initiated sign-in, a connection with no stored identifier, the right issuer on both, what the
 *   operator reads on the Security page, and the metadata document that names several entities.
 * @usage cd aimeat && pnpm exec vitest run test/unit/saml-issuer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import { samlLoginRouter } from '../../src/routes/saml-login.js';
import { parseIdpMetadata } from '../../src/services/sso/saml-sp.js';
import { setIdpMetadata } from '../../src/services/sso/connections.js';
import {
  resolveSecurityIncident, securityIncidentsOfType, type SecurityIncidentValue,
} from '../../src/services/security-incident.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { FAKE_IDP, OTHER_IDP, buildSamlResponse, buildIdpMetadataXml, requestIdFromAuthorizeUrl } from '../helpers/fake-saml-idp.js';

const NODE_ID = 'aimeat-local-001-dev';
const SP = 'contoso';        // SP-initiated only
const IDP = 'fabrikam';      // allows IdP-initiated
const EMPTY = 'tailspin';    // a record with no stored identifier
const STRANGER = 'https://fake-idp-one.example/another-organisation';

describe('the issuer of a SAML answer', () => {
  let storage: SqliteStorage;
  let server: http.Server;
  let base: string;
  let config: AimeatConfig;

  beforeAll(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: NODE_ID, ssoEnabled: true, loginRateLimitMax: 10000, loginRateLimitWindowMs: 60_000 };
    const kp = await generateKeyPair();
    await initNodeKeys(kp.publicKey, kp.privateKey);
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    app.use(samlLoginRouter(config, storage));
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    config.baseUrl = base;
    const now = new Date().toISOString();
    for (const [id, idpEntityId] of [[SP, FAKE_IDP.entityId], [IDP, FAKE_IDP.entityId], [EMPTY, '']]) {
      await storage.createSsoConnection({
        id, name: id, organismId: null, domains: ['contoso.com'],
        saml: { idpEntityId, ssoUrl: 'https://fake-idp-one.example/sso', idpCerts: [FAKE_IDP.cert] },
        allowIdpInitiated: id === IDP, loginVisibility: 'listed', createdBy: 'op', createdAt: now, updatedAt: now,
      });
    }
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    storage.close();
  });

  const incidents = async (): Promise<SecurityIncidentValue[]> =>
    (await securityIncidentsOfType(storage, config, 'sso_wrong_issuer')).map(r => r.value as SecurityIncidentValue);
  const open = async (): Promise<SecurityIncidentValue[]> => (await incidents()).filter(i => i.status === 'open');

  beforeEach(async () => {
    for (const i of await open()) await resolveSecurityIncident(storage, config, i.id);
  });

  type Opts = Partial<Parameters<typeof buildSamlResponse>[0]> & { nameId: string };
  async function post(conn: string, opts: Opts, relayState?: string): Promise<{ location: string | null; cookies: string }> {
    const acsUrl = `${base}/v1/ghii/login/saml/${conn}/acs`;
    const SAMLResponse = buildSamlResponse({ acsUrl, audience: `${base}/v1/sso/${conn}/metadata`, ...opts });
    const res = await fetch(acsUrl, {
      method: 'POST', redirect: 'manual', body: new URLSearchParams({ SAMLResponse, ...(relayState ? { RelayState: relayState } : {}) }),
    });
    expect(res.status).toBe(302);
    return { location: res.headers.get('location'), cookies: res.headers.getSetCookie().join('\n') };
  }
  async function spInitiated(conn: string, opts: Opts): ReturnType<typeof post> {
    const authz = await fetch(`${base}/v1/ghii/login/saml/${conn}`, { redirect: 'manual' });
    const url = authz.headers.get('location')!;
    return post(conn, { inResponseTo: requestIdFromAuthorizeUrl(url), ...opts }, new URL(url).searchParams.get('RelayState')!);
  }
  const refusedAsWrongIssuer = (r: { location: string | null; cookies: string }): void => {
    expect(r.location).toBe(`${base}/?auth_error=SAML_WRONG_ISSUER`);
    expect(r.cookies).not.toContain('aimeat_rt=');
    expect(r.cookies).not.toContain('aimeat_pending_signup=');
  };

  it('a wrong issuer is refused on a sign-in this server started', async () => {
    refusedAsWrongIssuer(await spInitiated(SP, { nameId: 'u-1', email: 'u1@contoso.com', issuer: STRANGER }));
  });

  it('a wrong issuer is refused on a sign-in the identity provider started', async () => {
    refusedAsWrongIssuer(await post(IDP, { nameId: 'u-2', email: 'u2@contoso.com', issuer: STRANGER }));
  });

  it('the right issuer signs in, on both', async () => {
    expect((await spInitiated(SP, { nameId: 'u-3', email: 'u3@contoso.com' })).location).toBe(`${base}/?aimeat_signup=1`);
    expect((await post(IDP, { nameId: 'u-4', email: 'u4@contoso.com' })).location).toBe(`${base}/?aimeat_signup=1`);
    expect(await open()).toEqual([]);
  });

  it('a connection with no stored identifier refuses every issuer and says that none is stored', async () => {
    refusedAsWrongIssuer(await spInitiated(EMPTY, { nameId: 'u-5', email: 'u5@contoso.com' }));
    expect((await open()).map(i => i.params)).toEqual([{ connection: EMPTY, expected: '-', received: FAKE_IDP.entityId }]);
  });

  it('the operator reads the identifier received and the one stored, once per connection until it is resolved', async () => {
    await Promise.all([1, 2, 3].map(n => post(IDP, { nameId: `u-6-${n}`, issuer: STRANGER })));
    await post(IDP, { nameId: 'u-6-4', issuer: STRANGER });
    const one = await open();
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({
      code: 'SAML_WRONG_ISSUER', params: { connection: IDP, expected: FAKE_IDP.entityId, received: STRANGER },
    });
    expect(one[0].detail).toContain(STRANGER);
    expect(one[0].detail).toContain(FAKE_IDP.entityId);
    expect(JSON.stringify(one[0])).not.toContain('u-6');

    await resolveSecurityIncident(storage, config, one[0].id);
    await post(IDP, { nameId: 'u-7', issuer: STRANGER });
    expect(await open()).toHaveLength(1);
  });

  // change-prover: an answer from a stranger opened the incident, and the company's own identity
  // provider then changed its identifier. Everybody was refused, and the incident named the stranger only.
  it('an open incident names a later identifier too, and the identifier stored now', async () => {
    const moved = 'https://fake-idp-one.example/moved';
    await post(IDP, { nameId: 'u-9', issuer: STRANGER });
    await Promise.all([post(IDP, { nameId: 'u-10', issuer: moved }), post(IDP, { nameId: 'u-11', issuer: STRANGER })]);
    let one = await open();
    expect(one).toHaveLength(1);
    expect(one[0].params).toEqual({ connection: IDP, expected: FAKE_IDP.entityId, received: `${moved}, ${STRANGER}` });
    expect(one[0].detail).toContain(moved);

    const wrong = 'https://second-wrong.example';
    expect(await setIdpMetadata(config, storage, IDP, { xml: buildIdpMetadataXml({ ...FAKE_IDP, entityId: wrong }) })).toMatchObject({ ok: true });
    await post(IDP, { nameId: 'u-12' });
    one = await open();
    expect(one.map(i => i.params)).toEqual([{ connection: IDP, expected: wrong, received: FAKE_IDP.entityId }]);
    expect(await setIdpMetadata(config, storage, IDP, { xml: buildIdpMetadataXml() })).toMatchObject({ ok: true });
  });

  it('an open incident names at most five identifiers, the newest ones', async () => {
    for (let n = 1; n <= 7; n++) await post(IDP, { nameId: `u-13-${n}`, issuer: `https://many.example/${n}` });
    expect((await open()).map(i => i.params!.received)).toEqual([[7, 6, 5, 4, 3].map(n => `https://many.example/${n}`).join(', ')]);
  });

  it('white space around an identifier is visible to the operator', async () => {
    await post(IDP, { nameId: 'u-14', issuer: ` ${FAKE_IDP.entityId}` });
    expect((await open())[0].params!.received).toBe(`" ${FAKE_IDP.entityId}"`);
  });

  it('an answer that is not signed with the connection\'s key opens nothing on the Security page', async () => {
    const before = (await incidents()).length;
    for (const signWith of [null, OTHER_IDP.key]) {
      const r = await post(IDP, { nameId: 'evil', issuer: STRANGER, signWith });
      expect(r.location).toBe(`${base}/?auth_error=SAML_INVALID_RESPONSE`);
    }
    expect(await incidents()).toHaveLength(before);
  });

  it('a very long issuer is cut in what the operator reads', async () => {
    await post(IDP, { nameId: 'u-8', issuer: `https://long.example/${'a'.repeat(5000)}` });
    expect((await open())[0].params!.received.length).toBeLessThanOrEqual(301);
  });
});

describe('the identifier read from a metadata document', () => {
  const inner = (xml: string): string => xml.replace(/^<\?xml[^>]*\?>/, '');
  it('is the entity that holds the identity provider, not the first entity of the document', () => {
    const sp = '<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://some-sp.example">'
      + '<md:SPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"/></md:EntityDescriptor>';
    const xml = `<md:EntitiesDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata">${sp}${inner(buildIdpMetadataXml())}</md:EntitiesDescriptor>`;
    expect(parseIdpMetadata(xml)?.idpEntityId).toBe(FAKE_IDP.entityId);
  });
  it('is read from a document with one entity as before', () => {
    expect(parseIdpMetadata(buildIdpMetadataXml())?.idpEntityId).toBe(FAKE_IDP.entityId);
  });
});
