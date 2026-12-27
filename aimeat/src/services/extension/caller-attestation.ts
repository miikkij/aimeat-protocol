/**
 * @file src/services/extension/caller-attestation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The caller claim the node signs onto an extension's outbound call:
 *   `ctx.fetch(url, { attest: true })` sends the header `AIMEAT-Caller`, a JWS that says who the
 *   extension acts for, which extension sends it, which host it is for and which request it covers.
 *
 *   WHY. An extension that calls a service of its own (a Microservices Central service, any backend)
 *   authenticates with one key per app and names the person in a header it writes itself
 *   (`x-person: ctx.caller.owner`). The key proves the app called; nothing proves the person. A leaked
 *   key speaks for every person the app knows, a bug in the script books an action under the wrong
 *   person, and in a dispute the service's log holds only what the app said. The node is the one party
 *   that checked the session, so the node signs the claim, and the service checks it with the node's
 *   published key (wish-node-allekirjoittaa-kutsujan-kun-extension-kutsuu-mikropalve, brief
 *   doc-mxf5je2qg3jx in the wish bucket).
 *
 *   THE TOKEN NEVER ENTERS THE SANDBOX. ctx.fetch adds the header on the host side after the script
 *   handed the request over, and the response is scrubbed of it (fetch-scrub.ts), so a script cannot
 *   read, keep or forward a claim. A script that writes an `AIMEAT-Caller` header itself is refused:
 *   the header name means "the node signed this".
 *
 *   THE FORMAT, which a verifier outside the node depends on and which therefore never changes
 *   in place (a change is a new `typ`):
 *     header  { alg: 'EdDSA', typ: 'aimeat-caller+jwt', kid: RFC 7638 thumbprint of the node's Ed25519 key }
 *     iss     the node's public address (config.baseUrl, no trailing slash)
 *     node    the node id
 *     aud     the origin of the address called
 *     sub     the person the call acts for (an account GHII, or a registered app party's ref);
 *             absent for a visitor nobody signed in as
 *     act     { sub: <the exact principal> } when an agent, an ecosystem app or a hosted app called
 *             in that person's name (RFC 8693 actor claim)
 *     caller_kind  person | agent | ecosystem | app | party | visitor
 *     unattended   true on a scheduled or workflow run, where nobody is present
 *     scope   the caller's permission words, space-separated, when it has any
 *     ext     <installer>/<extension name>;  app: the app the extension gates (config.app), if any
 *     htm     the method, upper case;  htu: origin + path of the address, no query and no fragment
 *     bdh     base64url SHA-256 of the body as sent; absent when there is no body
 *     iat, exp (iat + 60 s), jti (random, for the verifier's single use)
 *     roles   the person's roles in the Microservices Central service the call goes to, each
 *             `<service>:<role>`; only with `sub`, only when there is one (services/app/msc-roles/)
 *     org     the organisation the person acts for: the id of the organism the gated app belongs to,
 *             when the person is an active member of it; only with `sub`
 *   `roles` and `org` are two optional fields under the same `typ`, not a new format: a verifier
 *   that does not know them passes over them, and Microservices Central reads them under
 *   `aimeat-caller+jwt` (see the version history, 2026-12-20).
 *   The key is the node key, the one /.well-known/aimeat publishes as `public_key`: a token someone
 *   outside the node verifies keeps the node key, as the verifiable credential and the dataspace
 *   identity token do (auth/node-signer.ts, "WHAT IS NOT HERE").
 *
 *   ONLY OVER HTTPS, or http to localhost (a developer's own service), as the owner's provider key is
 *   sent (ctx.ts): the claim names a person and is a bearer credential for its 60 seconds.
 * @structure CALLER_HEADER · CALLER_TOKEN_TYP · CALLER_TOKEN_SECONDS · callerKindOf(caller) · claimRoles(roles) ·
 *   subjectOfCaller(caller, nodeId) · callerClaims(input) · claimedAppOf(extConfig, extension) · signCallerClaim(config, input) · assertAttestable(url) ·
 *   refuseOwnCallerHeader(headers)
 * @usage const token = await signCallerClaim(config, { caller, unattended, extension, app, url, method, body });
 * @version-history
 *   2026-12-20 — Two optional claims, `roles` and `org`, under the same typ (input `access`, from
 *     services/app/msc-roles/claim.ts). Decision: adding them is not a change of the format in place.
 *     The rule above protects a verifier from a claim it would read differently; an optional field it
 *     does not know is passed over (RFC 7519 §4: claims a verifier does not understand are ignored),
 *     every field it does know keeps its name, type and meaning, and no field became required.
 *     Microservices Central (its docs/api.md, "Roles and permissions") reads both under
 *     `aimeat-caller+jwt` and ignores what it does not know. A new typ would have made every Central
 *     that verifies claims today refuse every claim. Each role is held to Central's pattern
 *     (`<service>:<role>`, at most 200), because Central refuses the whole claim for one bad item
 *     (wish-aimeat-henkil-n-roolit-msc-palveluissa-sovelluskohtaisesti-j).
 *   2026-12-17 — claimedAppOf: the claim's `app` is config.app only when its owner half is the
 *     installer at the time of the call; a value naming another owner's app is left out (F-8d64e784ae).
 *   v1.0.0 — 2026-12-08 — Initial (wish-node-allekirjoittaa-kutsujan-kun-extension-kutsuu-mikropalve).
 */
import { createHash, randomUUID } from 'node:crypto';
import { SignJWT, calculateJwkThumbprint, exportJWK } from 'jose';
import type { AimeatConfig } from '../../config.js';
import type { ExtensionCtx } from './ctx-contract.js';
import { getNodeCryptoKeys } from '../../auth/jwt.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { principalKindOf, usageActorOfRoles } from '../caller-facts.js';
import { resolveGatedApp } from '../extension-access/members-only.js';

/** The request header the claim travels in. Header names are case-insensitive; this is the spelling sent. */
export const CALLER_HEADER = 'AIMEAT-Caller';
/** The JWS `typ` of the claim: a verifier refuses any other, so another token of the node cannot pass as one. */
export const CALLER_TOKEN_TYP = 'aimeat-caller+jwt';
/** How long a claim is valid. One request, sent at once: a minute covers clock skew and a slow connection. */
export const CALLER_TOKEN_SECONDS = 60;

export type CallerClaimKind = 'person' | 'agent' | 'ecosystem' | 'app' | 'party' | 'visitor';

/** What kind of principal the ctx caller is, read from what the node put into it. */
export function callerKindOf(caller: ExtensionCtx['caller']): CallerClaimKind {
  if (caller.anonymous) return 'visitor';
  if (caller.party) return 'party';
  // The node's one classifier (services/caller-facts.ts): an app grant by its roles, else the
  // identity's shape. An unattended run carries the owner's identity with the operator role, and is
  // the person here; the claim's `unattended` says nobody is present.
  if (usageActorOfRoles(caller.roles) === 'app') return 'app';
  const kind = principalKindOf(caller.gaii);
  return kind === 'eco' ? 'ecosystem' : kind;
}

export interface CallerClaimInput {
  caller: ExtensionCtx['caller'];
  /** A run nobody is present for (services/extension/system-run.ts). */
  unattended: boolean;
  /** From the extension record, never from the request. */
  extension?: { name: string; owner: string };
  /** The app the extension gates (its config.app), when it names one. */
  app?: string;
  url: string;
  method: string;
  body?: string;
  /** The person's roles and organisation for this call (services/app/msc-roles/claim.ts); absent: neither. */
  access?: { roles?: string[]; org?: string };
}

/** A claim role as Central accepts one: `<service>:<role>` in its patterns. */
const CLAIM_ROLE_RE = /^[a-z][a-z0-9-]{1,39}:[a-z][a-z0-9_-]{0,63}$/;
/** The most roles one claim carries; Central refuses a claim with more. */
const CLAIM_ROLES_MAX = 200;
/** The longest `org` a claim carries: an organism id is far shorter. */
const CLAIM_ORG_MAX = 200;

/**
 * The roles a claim may carry: Central's pattern only, each once, sorted, at most 200. Central
 * refuses the whole claim for one item out of shape, so an item out of shape is left out here
 * rather than sent.
 */
export function claimRoles(roles: readonly unknown[] | undefined): string[] {
  const kept = new Set<string>();
  for (const r of roles ?? []) if (typeof r === 'string' && CLAIM_ROLE_RE.test(r)) kept.add(r);
  return [...kept].sort().slice(0, CLAIM_ROLES_MAX);
}

/** The roles and org fields of a claim: only for a claim that names a person. */
function accessClaims(sub: string | undefined, access: CallerClaimInput['access']): Record<string, unknown> {
  if (!sub || !access) return {};
  const roles = claimRoles(access.roles);
  const org = typeof access.org === 'string' && access.org && access.org.length <= CLAIM_ORG_MAX ? access.org : null;
  return { ...(roles.length ? { roles } : {}), ...(org ? { org } : {}) };
}

/** The person the call acts for, as a full identity, or undefined for a visitor. */
function subjectOf(caller: ExtensionCtx['caller'], kind: CallerClaimKind, nodeId: string): string | undefined {
  if (kind === 'visitor') return undefined;
  if (kind === 'party') return caller.party!.ref;
  if (caller.gaii.includes('@')) return ownerGhiiOf(caller.gaii);
  return caller.owner ? `${caller.owner}@${nodeId}` : undefined;
}

/** The claim's caller_kind and sub for this caller, as callerClaims writes them: for what the claim is asked to carry. */
export function subjectOfCaller(caller: ExtensionCtx['caller'], nodeId: string): { kind: CallerClaimKind; sub?: string } {
  const kind = callerKindOf(caller);
  const sub = subjectOf(caller, kind, nodeId);
  return sub ? { kind, sub } : { kind };
}

/** The claims of one call, without the times and the jti (signCallerClaim adds those). */
export function callerClaims(config: Pick<AimeatConfig, 'baseUrl' | 'nodeId'>, input: CallerClaimInput): Record<string, unknown> {
  const target = new URL(input.url);
  const kind = callerKindOf(input.caller);
  const sub = subjectOf(input.caller, kind, config.nodeId);
  const actor = (kind === 'agent' || kind === 'ecosystem' || kind === 'app') && input.caller.gaii !== sub ? input.caller.gaii : null;
  const scopes = (input.caller.scopes ?? []).filter(s => typeof s === 'string' && s);
  return {
    iss: config.baseUrl.replace(/\/+$/, ''),
    node: config.nodeId,
    aud: target.origin,
    ...(sub ? { sub } : {}),
    ...(actor ? { act: { sub: actor } } : {}),
    caller_kind: kind,
    ...(input.unattended ? { unattended: true } : {}),
    ...(scopes.length ? { scope: scopes.join(' ') } : {}),
    ...(input.extension ? { ext: `${input.extension.owner}/${input.extension.name}` } : {}),
    ...(input.app ? { app: input.app } : {}),
    ...accessClaims(sub, input.access),
    htm: (input.method || 'GET').toUpperCase(),
    htu: `${target.origin}${target.pathname}`,
    ...(input.body ? { bdh: createHash('sha256').update(input.body, 'utf8').digest('base64url') } : {}),
  };
}

/**
 * The app a claim may name for this extension: its config.app when the app's owner half is the
 * extension's installer as the record names it at the time of the call, else none. config.app is a
 * plain config field an account holder may change after the install, and the node signs the claim,
 * so a value naming another owner's app would have the node vouch that a call came from that owner's
 * app (F-8d64e784ae). The owner half is asked as every runtime reader of the gated app asks it
 * (services/extension-access/members-only.ts resolveGatedApp). A bare file name with no owner half names no other
 * owner and is kept as written.
 */
export function claimedAppOf(
  extConfig: Record<string, unknown> | undefined, extension: { owner: string } | undefined,
): string | undefined {
  const app = typeof extConfig?.app === 'string' ? extConfig.app : '';
  if (!app) return undefined;
  if (!app.includes('/')) return app;
  return extension && resolveGatedApp({ config: { app }, installedBy: extension.owner }) ? app : undefined;
}

/** The kid of the node key, computed once per key object. */
const kidOf = new WeakMap<CryptoKey, Promise<string>>();
function nodeKid(publicKey: CryptoKey): Promise<string> {
  let kid = kidOf.get(publicKey);
  if (!kid) { kid = exportJWK(publicKey).then(jwk => calculateJwkThumbprint(jwk)); kidOf.set(publicKey, kid); }
  return kid;
}

/** The signed claim for one outbound call: a compact JWS for the AIMEAT-Caller header. */
export async function signCallerClaim(config: Pick<AimeatConfig, 'baseUrl' | 'nodeId'>, input: CallerClaimInput): Promise<string> {
  const { privateKey, publicKey } = getNodeCryptoKeys();
  return new SignJWT(callerClaims(config, input))
    .setProtectedHeader({ alg: 'EdDSA', typ: CALLER_TOKEN_TYP, kid: await nodeKid(publicKey) })
    .setJti(randomUUID()).setIssuedAt().setExpirationTime(`${CALLER_TOKEN_SECONDS}s`)
    .sign(privateKey);
}

/** The `attest` option of ctx.fetch: true or false, absent is false. Any other value is refused, not guessed. */
export function fetchAttest(value: unknown): boolean {
  if (value === undefined || value === null || value === false) return false;
  if (value === true) return true;
  throw new Error(`Fetch refused: attest ${JSON.stringify(value) ?? String(value)} is not one ctx.fetch knows; it is true or false.`);
}

/**
 * Refuse an address the claim may not be sent to: anything but https, except http to localhost on
 * this machine. Thrown, so the script learns why, and before any secret is resolved for the call.
 */
export function assertAttestable(url: string): void {
  if (!URL.canParse(url)) throw new Error('Fetch refused: attest needs a full address (https://host/path).');
  const u = new URL(url);
  if (u.protocol === 'https:') return;
  if (u.protocol === 'http:' && u.hostname.toLowerCase() === 'localhost') return;
  throw new Error(`Fetch refused: attest sends the caller claim only over https, and ${u.origin} is not. The claim names a person, so it never travels in clear text.`);
}

/** Refuse a script's own AIMEAT-Caller header: that name means the node signed it. */
export function refuseOwnCallerHeader(headers: Record<string, string> | undefined): void {
  if (!headers) return;
  const own = CALLER_HEADER.toLowerCase();
  if (Object.keys(headers).some(h => h.toLowerCase() === own)) {
    throw new Error(`Fetch refused: the ${CALLER_HEADER} header is the node's own. Pass { attest: true } and the node adds it.`);
  }
}
