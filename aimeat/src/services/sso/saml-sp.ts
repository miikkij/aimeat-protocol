/**
 * @file src/services/sso/saml-sp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SAML service-provider half of an SSO connection (BR-04), as a thin wrapper over
 *   @node-saml/node-saml — chosen precisely so that XML signature validation is NEVER ours:
 *   signature wrapping and comment-injection bypasses have been found in every hand-rolled
 *   verifier, and in this library's own past (CVE-2025-54419, fixed in the pinned >=5.1.0).
 *
 *   WHAT THE WRAPPER DECIDES, so the routes do not:
 *   - The SP identity: entityID and metadata URL are `<baseUrl>/v1/sso/<id>/metadata`, the ACS is
 *     `<baseUrl>/v1/ghii/login/saml/<id>/acs`. One connection, one SP identity — two organisations
 *     never share an Audience.
 *   - InResponseTo: 'always' unless the connection explicitly allows IdP-initiated login, in which
 *     case 'ifPresent' (an unsolicited Response is the classic replay surface). The request ids
 *     are in the node's short-lived store, so a sign-in begun on one process ends on another.
 *   - Replay: every accepted assertion's id is spent in the node's storage until the assertion
 *     expires (rejectReplayedAssertions), so one assertion signs in once, on every process.
 *   - Issuer: an answer must name the identity provider stored on the connection (idpIssuer). What a
 *     refusal leaves for the operator is issuer-refusal.ts.
 *   - IdP metadata parsing (entityID, HTTP-Redirect SSO URL, signing certificates) lives here too,
 *     because it is the one other place XML is read; @xmldom/xmldom with namespace-aware lookups,
 *     never regex.
 * @structure samlForConnection() / spEntityId() / spAcsUrl() / spMetadataXml() / parseIdpMetadata()
 * @usage const saml = samlForConnection(config, conn, storage); const url = await saml.getAuthorizeUrlAsync(state, {});
 * @version-history
 *   v1.3.0 — 2026-12-30 — The issuer of an answer is compared with the connection's stored identifier;
 *     until now it was not compared. The identifier is read from the entity that holds the identity
 *     provider, not from the first entity of the metadata document.
 *   v1.2.0 — 2026-12-20 — The SP-initiated request ids are kept in the node's short-lived store
 *     (services/ephemeral-claims.ts, kind `saml-request`) instead of the instance's memory, so a
 *     sign-in begun on one process ends on another and survives a restart between authorize and ACS.
 *   v1.1.0 — 2026-12-15 — A received assertion is accepted once: its id is spent in storage
 *     (services/request/assertion-spend.ts) until it expires, so a captured IdP-initiated Response no longer
 *     signs in again. The instance is rebuilt only when the SAML configuration changes, not on each
 *     lastLoginAt or lastScimRequestAt stamp, so a sign-in in flight survives a SCIM call (F-17c87c5ca8).
 *   v1.0.0 — 2026-08-23 — Initial (BR-04 phase 2).
 */
import { SAML, ValidateInResponseTo, type CacheProvider } from '@node-saml/node-saml';
import { oneTimeStore } from '../ephemeral-claims.js';
import { DOMParser, type Element as XmlElement } from '@xmldom/xmldom';
import type { AimeatConfig } from '../../config.js';
import type { Storage, SsoConnectionRecord, SsoConnectionSaml } from '../../storage/interface.js';
import { spendAssertionIdentity } from '../request/assertion-spend.js';

const MD_NS = 'urn:oasis:names:tc:SAML:2.0:metadata';
const DSIG_NS = 'http://www.w3.org/2000/09/xmldsig#';
const REDIRECT_BINDING = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';

/** The SP entityID doubles as the public metadata URL — one string to paste into an IdP console. */
export function spEntityId(config: AimeatConfig, connectionId: string): string {
  return `${config.baseUrl}/v1/sso/${connectionId}/metadata`;
}

export function spAcsUrl(config: AimeatConfig, connectionId: string): string {
  return `${config.baseUrl}/v1/ghii/login/saml/${connectionId}/acs`;
}

/**
 * One node-saml instance per connection, rebuilt when the connection's SAML configuration changes.
 * The request ids and the spent assertions are in the node's storage (cacheFor), so an instance holds
 * no sign-in state of its own: a rebuilt instance, another process or a restart between authorize and
 * ACS all answer the same.
 *
 * The key is the configuration the instance is built from, never `updatedAt`: the sign-in and the
 * SCIM endpoint stamp lastLoginAt and lastScimRequestAt on the record, which moves updatedAt, and a
 * rebuild on each stamp emptied the request ids of the sign-ins in flight when they lived on the
 * instance (u002 note 8, F-17c87c5ca8).
 */
// process-local: the node-saml instances, per connection; their request ids and spent assertions are in storage.
const instanceCache = new Map<string, { fingerprint: string; instance: SAML }>();

/** What the instance is built from: a change here builds a new one, nothing else does. */
function samlFingerprint(config: AimeatConfig, conn: SsoConnectionRecord): string {
  const s = conn.saml!;
  return JSON.stringify([config.baseUrl, conn.allowIdpInitiated, s.idpEntityId, s.ssoUrl, s.idpCerts, s.nameIdFormat ?? null]);
}

/**
 * The SP-initiated requests waiting for their Response, in the node's short-lived store
 * (services/ephemeral-claims.ts), which every process of the node reads: a sign-in begun on one
 * process ends on another, and survives a restart between the two steps, as the MCP OAuth codes and
 * the passkey ceremonies do. They were in each process's memory, so a deploy that moved traffic to a
 * new process mid sign-in refused it as unsolicited.
 */
const samlRequests = oneTimeStore<string>('saml-request');
/** How long a request id is accepted: node-saml's own requestIdExpirationPeriodMs default, 8 hours. */
const REQUEST_ID_TTL_MS = 8 * 60 * 60 * 1000;

/**
 * The cache node-saml keeps its state in. Request ids are in the node's short-lived store
 * (samlRequests). A received assertion's id (saveIfAbsentAsync, which node-saml calls only for that) is
 * spent in the node's shared store through services/request/assertion-spend.ts until the assertion expires, so
 * a second process, a rebuilt instance or a restart refuses it too (F-17c87c5ca8).
 */
function cacheFor(storage: Storage, config: AimeatConfig, conn: SsoConnectionRecord): CacheProvider {
  const audience = spEntityId(config, conn.id);
  // A request id is stored under the connection's SP identity, so one connection never answers
  // another's request, and it is valid as long as node-saml accepts it (REQUEST_ID_TTL_MS).
  const at = (key: string): string => `${audience}\u0000${key}`;
  const live = (entry: { data: string; expiresAt: number } | null): string | null =>
    entry && entry.expiresAt > Date.now() ? entry.data : null;
  return {
    saveAsync: async (key, value) => {
      await samlRequests.put(at(key), value, Date.now() + REQUEST_ID_TTL_MS);
      return { value, createdAt: Date.now() };
    },
    getAsync: async (key) => live(await samlRequests.get(at(key))),
    removeAsync: async (key) => (key === null ? null : live(await samlRequests.take(at(key)))),
    // One caller receives it: of two copies of a Response, on one process or two, one is accepted.
    consumeAsync: async (key) => live(await samlRequests.take(at(key))),
    saveIfAbsentAsync: async (key, _value, expiresAtMs) => {
      // node-saml's key is ["assertion", <IdP issuer>, <assertion ID>].
      const [, issuer, id] = JSON.parse(key) as [string, string, string];
      const spent = await spendAssertionIdentity(storage,
        { issuer: `saml:${issuer}`, audience, jti: id }, Math.ceil(expiresAtMs / 1000));
      return spent.ok;
    },
  };
}

/** Build the node-saml instance for one connection. Throws if the connection has no SAML half. */
export function samlForConnection(config: AimeatConfig, conn: SsoConnectionRecord, storage: Storage): SAML {
  const saml = conn.saml;
  if (!saml || !saml.ssoUrl || saml.idpCerts.length === 0) {
    throw new Error(`SSO connection "${conn.id}" has no usable SAML configuration`);
  }
  const fingerprint = samlFingerprint(config, conn);
  const cached = instanceCache.get(conn.id);
  if (cached && cached.fingerprint === fingerprint) return cached.instance;
  const instance = buildSaml(config, conn, cacheFor(storage, config, conn));
  instanceCache.set(conn.id, { fingerprint, instance });
  return instance;
}

function buildSaml(config: AimeatConfig, conn: SsoConnectionRecord, cacheProvider: CacheProvider): SAML {
  const saml = conn.saml!;
  return new SAML({
    callbackUrl: spAcsUrl(config, conn.id),
    entryPoint: saml.ssoUrl,
    issuer: spEntityId(config, conn.id),
    audience: spEntityId(config, conn.id),
    // The answer must name the identity provider stored on the connection: one that signs for several
    // organisations with one key passes the signature check for all of them. A record without an
    // identifier compares against '', which no issuer equals, so it refuses instead of not checking.
    idpIssuer: saml.idpEntityId ?? '',
    idpCert: saml.idpCerts.length === 1 ? saml.idpCerts[0] : saml.idpCerts,
    identifierFormat: saml.nameIdFormat || null,
    // The ASSERTION signature is the requirement. Requiring the outer Response to be signed as
    // well (node-saml's default) would refuse Entra's out-of-the-box behaviour, which signs the
    // assertion only; one signature over the assertion is the SAML profile's own minimum.
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    validateInResponseTo: conn.allowIdpInitiated
      ? ValidateInResponseTo.ifPresent
      : ValidateInResponseTo.always,
    acceptedClockSkewMs: 5000,
    // One assertion, one sign-in: an IdP-initiated Response is tied to no request, so without this a
    // captured one signed in again until it expired (F-17c87c5ca8). The ids are kept in storage (cacheFor).
    rejectReplayedAssertions: true,
    cacheProvider,
  });
}

/**
 * The SP metadata document an IdP imports. No signing/decryption certs: this SP does neither.
 * Deliberately does NOT require the IdP half to be configured yet — an operator hands this URL to
 * the IdP console FIRST, so the instance here uses placeholder IdP values that metadata
 * generation never reads.
 */
export function spMetadataXml(config: AimeatConfig, conn: SsoConnectionRecord): string {
  const sp = new SAML({
    callbackUrl: spAcsUrl(config, conn.id),
    issuer: spEntityId(config, conn.id),
    entryPoint: conn.saml?.ssoUrl || 'https://idp.invalid/sso',
    idpIssuer: false,   // this instance reads no answer; buildSaml() is the one that does
    idpCert: conn.saml?.idpCerts?.length ? conn.saml.idpCerts : 'placeholder',
    identifierFormat: conn.saml?.nameIdFormat || null,
  });
  return sp.generateServiceProviderMetadata(null, null);
}

/** First text content of a namespaced descendant, trimmed, or null. */
function textOf(el: XmlElement, ns: string, local: string): string | null {
  const nodes = el.getElementsByTagNameNS(ns, local);
  const raw = nodes.length ? nodes.item(0)?.textContent : null;
  const trimmed = raw?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Read the three things a connection needs out of an IdP metadata document. Returns null when the
 * document is not IdP metadata at all; throws nothing — the caller turns null into a 400.
 */
export function parseIdpMetadata(xml: string): Pick<SsoConnectionSaml, 'idpEntityId' | 'ssoUrl' | 'idpCerts'> | null {
  let doc: ReturnType<DOMParser['parseFromString']>;
  try {
    doc = new DOMParser({ onError: () => { /* collected below: a broken doc has no EntityDescriptor */ } })
      .parseFromString(xml, 'text/xml');
  } catch {
    // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer: not XML
    return null;
  }
  const idp = doc.getElementsByTagNameNS(MD_NS, 'IDPSSODescriptor').item(0);
  // The entity that holds this identity provider: a document with several entities (EntitiesDescriptor)
  // can name another one first, and every answer is compared with the identifier read here.
  const entity = idp?.parentNode as XmlElement | null | undefined;
  if (!idp || entity?.namespaceURI !== MD_NS || entity.localName !== 'EntityDescriptor') return null;
  const idpEntityId = entity.getAttribute('entityID')?.trim();
  if (!idpEntityId) return null;

  // The HTTP-Redirect SSO endpoint — the binding this SP's authorize step uses.
  let ssoUrl: string | null = null;
  const ssoNodes = idp.getElementsByTagNameNS(MD_NS, 'SingleSignOnService');
  for (let i = 0; i < ssoNodes.length; i++) {
    const n = ssoNodes.item(i)!;
    if (n.getAttribute('Binding') === REDIRECT_BINDING) { ssoUrl = n.getAttribute('Location'); break; }
  }
  if (!ssoUrl) return null;

  // Signing certificates. A KeyDescriptor with no `use` attribute counts (many IdPs omit it), and
  // several certificates are kept — that is how an IdP's certificate rollover works.
  const idpCerts: string[] = [];
  const keys = idp.getElementsByTagNameNS(MD_NS, 'KeyDescriptor');
  for (let i = 0; i < keys.length; i++) {
    const key = keys.item(i)! as unknown as XmlElement;
    const use = key.getAttribute('use');
    if (use && use !== 'signing') continue;
    const cert = textOf(key, DSIG_NS, 'X509Certificate');
    if (cert) idpCerts.push(cert.replace(/\s+/g, ''));
  }
  if (idpCerts.length === 0) return null;

  return { idpEntityId, ssoUrl, idpCerts };
}
