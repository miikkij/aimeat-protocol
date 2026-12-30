/**
 * @file src/services/sso/issuer-refusal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a SAML answer from the wrong identity provider leaves behind for the operator.
 *   node-saml compares the issuer of an answer with the identifier stored on the connection
 *   (saml-sp.ts, `idpIssuer`) once the signature holds, so an identity provider that signs for several
 *   organisations with one key cannot sign another organisation's people in. A connection whose stored
 *   identifier is wrong or missing refuses everybody the same way, and only the operator can correct
 *   it: the Security page gets one incident that names the identifier received and the one stored.
 *
 *   ONE open incident per connection. The sign-in endpoint is public, and an identity provider that
 *   shares its key can post as many answers as the rate limit admits. The open one names the newest
 *   identifiers received, so an answer that needs no action does not hide a later one that does.
 * @structure wrongIssuerOf(err, expected) · reportWrongIssuer(storage, config, connectionId, wrong)
 * @usage const wrong = wrongIssuerOf(err, conn.saml.idpEntityId); if (wrong) await reportWrongIssuer(storage, config, conn.id, wrong);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import {
  changeSecurityIncident, recordSecurityIncident, securityIncidentsOfType, securityOwner, type SecurityIncidentValue,
} from '../security-incident.js';
import { UNCHANGED } from '../record-cas.js';
import { logger } from '../../utils/logger.js';

export const WRONG_ISSUER_INCIDENT_TYPE = 'sso_wrong_issuer';
/** The `auth_error` code of the redirect, and the incident's code. */
export const WRONG_ISSUER_CODE = 'SAML_WRONG_ISSUER';

/** SAML caps an entity id at 1024 characters; the operator needs enough to recognise it. */
const SHOWN_LENGTH = 300;
/** Written where there is no identifier to name. */
const NONE = '-';
/** How many identifiers one incident names, the newest first, and what stands between them (none holds a space). */
const NAMED = 5;
const BETWEEN = ', ';

export interface WrongIssuer {
  /** The identifier stored on the connection, '' when there is none. */
  expected: string;
  /** The identifier the answer named, null when it named none. */
  received: string | null;
}

/**
 * The issuer mismatch behind a refusal of node-saml, or null when the answer was refused for another
 * reason. The library throws a plain Error, so its sentence is what there is to read; `expected` is
 * known here, so the text after it is the identifier received, whatever that holds.
 */
export function wrongIssuerOf(err: unknown, expected: string): WrongIssuer | null {
  const message = err instanceof Error ? err.message : '';
  if (message === 'Missing SAML issuer') return { expected, received: null };
  const before = `Unknown SAML issuer. Expected: ${expected} Received: `;
  return message.startsWith(before) ? { expected, received: message.slice(before.length) } : null;
}

/** An identifier as the operator reads it; quoted when white space around it is what makes it another one. */
function shown(id: string | null): string {
  if (!id) return NONE;
  const visible = id === id.trim() ? id : JSON.stringify(id);
  return visible.length > SHOWN_LENGTH ? `${visible.slice(0, SHOWN_LENGTH)}…` : visible;
}

// process-local: puts the reports of one connection in a row; the open incident in storage is the bound.
const reporting = new Map<string, Promise<void>>();

/**
 * Open the connection's incident, or add the identifier to the open one. Never throws: the sign-in is
 * refused either way.
 */
export function reportWrongIssuer(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, connectionId: string, wrong: WrongIssuer,
): Promise<void> {
  const report = (reporting.get(connectionId) ?? Promise.resolve())
    .then(() => writeIncident(storage, config, connectionId, wrong))
    .catch((err: unknown) => {
      logger.warn('SAML wrong issuer: the Security page entry is best-effort', { connection: connectionId, error: String(err) });
    })
    .finally(() => { if (reporting.get(connectionId) === report) reporting.delete(connectionId); });
  reporting.set(connectionId, report);
  return report;
}

async function writeIncident(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, connectionId: string, wrong: WrongIssuer,
): Promise<void> {
  const expected = shown(wrong.expected);
  const received = shown(wrong.received);
  const open = (await securityIncidentsOfType(storage, config, WRONG_ISSUER_INCIDENT_TYPE))
    .find(r => isOpenFor(r.value as SecurityIncidentValue, connectionId));
  if (!open) {
    await recordSecurityIncident(storage, config, {
      type: WRONG_ISSUER_INCIDENT_TYPE,
      code: WRONG_ISSUER_CODE,
      actorGhii: securityOwner(config.nodeId),
      source: 'saml',
      ...sentence(connectionId, expected, received),
    });
    return;
  }
  // An open incident is kept true: one organisation's answer may have opened it before the company's
  // own identity provider changed its identifier, and that one is what the operator has to see. Another
  // stored identifier makes the earlier answers history, so the list starts again.
  await changeSecurityIncident(storage, open, cur => {
    if (!isOpenFor(cur, connectionId)) return UNCHANGED;
    const earlier = cur.params?.expected === expected ? (cur.params.received ?? '').split(BETWEEN) : [];
    if (earlier.includes(received)) return UNCHANGED;
    return { ...cur, ...sentence(connectionId, expected, [received, ...earlier].slice(0, NAMED).join(BETWEEN)) };
  });
}

const isOpenFor = (i: SecurityIncidentValue, connectionId: string): boolean =>
  i.status === 'open' && i.params?.connection === connectionId;

/** The incident's words: `params` fill the Security page's sentence, `detail` is the full English text. */
function sentence(connection: string, expected: string, received: string): { detail: string; params: Record<string, string> } {
  return {
    detail: `Sign-ins through the connection ${connection} were refused: the answers were signed with the connection's key, and they do not come from `
      + `the identity provider stored on the connection. Identifier in the refused answers: ${received}. Identifier stored: ${expected}. If the `
      + 'organisation\'s own identifier is among the refused ones, nobody can sign in through the connection until its identity provider metadata is '
      + 'imported again (the Organisation sign-in page, or aimeat_admin_sso_idp_metadata). If it is not, other organisations\' sign-ins were refused, '
      + 'and the connection needs no change.',
    params: { connection, expected, received },
  };
}
