/**
 * @file src/config/security.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two door-defence settings and their defaults, kept together because they answer
 *   one question: what happens when somebody is refused.
 *
 *   The refusal LOG answers who tried, from where, at which door and with what — the detail a
 *   counter cannot carry. The TARPIT answers what it should cost them to try again.
 *
 *   Its own file rather than more lines in config.ts and config-types.ts, which were both one
 *   change away from the 800-line ceiling. Splitting by pure extraction keeps the diff to the thing
 *   being added instead of reflowing a file two sessions are working in.
 *
 *   Two of the settings keep a deprecated sign-in alive, and each names the release that removes it
 *   (OWNER_KEY_LOGIN_REMOVED_IN, WS_QUERY_TOKEN_REMOVED_IN). From that release the setting has no
 *   effect: the default is off, and the code path that reads it asks the version again
 *   (ownerKeyLoginAllowed, wsQueryTokenAllowed), so a live config change cannot turn it back on
 *   (Core 2026-11 AUTH-05, AUTH-24, HTTP-08).
 * @structure SecurityDoorConfig · securityDoorDefaults() · OWNER_KEY_LOGIN_REMOVED_IN ·
 *   WS_QUERY_TOKEN_REMOVED_IN · ownerKeyLoginAllowed(config, version?) · wsQueryTokenAllowed(config, version?)
 * @usage
 *   interface AimeatConfig extends SecurityDoorConfig { … }
 *   return { ...securityDoorDefaults(), … };
 *   if (!ownerKeyLoginAllowed(config)) refuse();
 * @version-history
 *   v1.7.1 — 2026-11-15 — requestBodyCheck's comment: the refusal comes after the route's own middleware.
 *   v1.7.0 — 2026-11-14 — requestBodyCheck (AIMEAT_REQUEST_BODY_CHECK: observe, enforce; default
 *     enforce): whether a request body that does not match openapi.yaml is refused (structure
 *     programme 2026-11, unit 1).
 *   v1.6.0 — 2026-11-14 — secretShareMaxBytes (AIMEAT_SECRET_SHARE_MAX_BYTES, default 1 MB): the largest
 *     secret one share holds (services/secret-shares/rules.ts); secretShareCheck
 *     (AIMEAT_SECRET_SHARE_CHECK, default true): the check call to a deposited secret's service.
 *   v1.5.0 — 2026-10-25 — secretHostAskDefault (AIMEAT_SECRET_HOST_ASK_DEFAULT, default true): the node's
 *     default for "Ask me before my secret is sent to a new address for the first time" (secaudit2026oct22).
 *   v1.4.0 — 2026-10-12 — OWNER_KEY_LOGIN_REMOVED_IN and WS_QUERY_TOKEN_REMOVED_IN (4.0.0) with
 *     ownerKeyLoginAllowed and wsQueryTokenAllowed: from that release both are off whatever the
 *     environment or a live change says (wish-4-0-0-n-poistot-koodiin-versioporttina-ei-kommenttina).
 *   v1.3.0 — 2026-10-09 — wsQueryToken (AIMEAT_WS_QUERY_TOKEN, default true, deprecated, removed in
 *     4.0.0): a WebSocket upgrade still takes ?token=; off, it is refused (secrets audit 2026-10-09, d3).
 *   v1.2.0 — 2026-10-09 — ownerKeyLogin (AIMEAT_OWNER_KEY_LOGIN, default true, deprecated, removed in
 *     4.0.0): the legacy owner-key sign-in can be switched off now (secrets audit 2026-10-09, S2).
 *   v1.1.0 — 2026-10-09 — adminSetupOpenAfterFirstOperator (AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR,
 *     default false): POST /v1/admin/setup/register stays open after the first operator, for test
 *     nodes only (secrets audit 2026-10-09, 1.4). Here because config.ts and config-types.ts are at
 *     799 lines.
 *   v1.0.0 — 2026-08-17 — Initial: the refusal log and the credential-door tarpit.
 */
import { getSoftwareVersion, versionAtLeast } from '../utils/version.js';
import { bodyCheckModeFrom, type BodyCheckMode } from '../data/openapi-body-modes.js';

/** The release in which the owner-key sign-in on POST /v1/auth/token is gone (Core 2026-11 AUTH-05). */
export const OWNER_KEY_LOGIN_REMOVED_IN = '4.0.0';
/** The release in which a session token in a WebSocket upgrade URL (`?token=`) is gone (Core 2026-11 AUTH-24). */
export const WS_QUERY_TOKEN_REMOVED_IN = '4.0.0';

/** Whether this node signs an owner in with the account key: the setting, and only before the removal. */
export function ownerKeyLoginAllowed(config: Pick<SecurityDoorConfig, 'ownerKeyLogin'>, version: string = getSoftwareVersion()): boolean {
  return config.ownerKeyLogin && !versionAtLeast(version, OWNER_KEY_LOGIN_REMOVED_IN);
}

/** Whether a WebSocket upgrade may carry `?token=`: the setting, and only before the removal. */
export function wsQueryTokenAllowed(config: Pick<SecurityDoorConfig, 'wsQueryToken'>, version: string = getSoftwareVersion()): boolean {
  return config.wsQueryToken && !versionAtLeast(version, WS_QUERY_TOKEN_REMOVED_IN);
}

export interface SecurityDoorConfig {
  /**
   * The refusal log: every 401 and 403 this node answers, one JSON line each, so an operator can
   * see who is trying and with what rather than only how many were refused since boot.
   * Empty disables it. AIMEAT_AUTH_LOG_PATH.
   */
  authLogPath: string;
  /** Byte ceiling before the refusal log rotates (one generation kept). AIMEAT_AUTH_LOG_MAX_BYTES. */
  authLogMaxBytes: number;

  // ── Export to the organisation's monitoring (services/node-admin/siem-export.ts) ──
  /** Syslog target for security events, `udp://host:port` or `tcp://host:port`; empty sends nothing. AIMEAT_SIEM_SYSLOG. */
  siemSyslog: string;
  /** OTLP/HTTP logs endpoint (e.g. https://collector:4318/v1/logs); empty sends nothing. AIMEAT_SIEM_OTLP_URL. */
  siemOtlpUrl: string;
  /** Which kinds go out: refusal, operator, incident, team, trail. Empty: every kind but trail. AIMEAT_SIEM_EVENTS. */
  siemEvents: string;
  /** The shape each event leaves in: aimeat (default), ocsf, ecs or cef. AIMEAT_SIEM_FORMAT. */
  siemFormat: string;
  /** HTTPS webhook for security events, a JSON batch a second; empty sends nothing. AIMEAT_SIEM_WEBHOOK_URL. */
  siemWebhookUrl: string;
  /** Signs each webhook batch with HMAC-SHA256 (X-AIMEAT-Signature); a secret. AIMEAT_SIEM_WEBHOOK_SECRET. */
  siemWebhookSecret: string;

  // ── Credential-door tarpit (per IP, growing with each refusal) ──
  loginTarpitEnabled: boolean;
  /** Refusals that cost nothing, so a mistyped password is not punished. */
  loginTarpitFreeFailures: number;
  /** Added delay per refusal beyond the free ones. */
  loginTarpitStepMs: number;
  /** The longest any single request is held. */
  loginTarpitMaxDelayMs: number;
  /** Refusals after which the door answers 429 immediately instead of holding the connection. */
  loginTarpitBlockAfter: number;
  /** How long a penalty takes to decay if nothing else arrives. */
  loginTarpitWindowMs: number;
  /** How many requests may be asleep in the tarpit at once before it sheds instead of holding. */
  loginTarpitMaxConcurrent: number;

  /**
   * Whether POST /v1/admin/setup/register still creates an operator once the node has one. Off: the
   * route answers 410 SETUP_CLOSED after the first operator, and an operator adds another through
   * the Owners page (POST /v1/admin/roles/grant). On only for a test node whose suites register
   * several operators with the admin password; never on a public node.
   * AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR, default false.
   */
  adminSetupOpenAfterFirstOperator: boolean;

  /**
   * Whether POST /v1/auth/token still signs an owner in with the account's Ed25519 signing key (the
   * legacy owner-key sign-in RFC v4.0 deprecates). DEPRECATED: default on in 3.x, because the auth
   * SDK's password-less registration and existing scripts use it; removed in 4.0.0. Even when on, an
   * account with two-step sign-in armed is refused on this route, and the key is replaced when the
   * password is reset. AIMEAT_OWNER_KEY_LOGIN, default true.
   */
  ownerKeyLogin: boolean;

  /**
   * Whether a WebSocket upgrade (/v1/realtime/ws, /v1/personal/tunnel, /v1/connect/tunnel) still takes
   * the session token in its URL as `?token=`. A reverse proxy writes URLs to its access log, so that
   * log held live session tokens (secrets audit 2026-10-09, d3); current clients use a single-use
   * ticket (POST /v1/ws/ticket) or an Authorization header. DEPRECATED: default on in 3.x for older
   * clients, removed in 4.0.0. Off: the upgrade answers 401 WS_QUERY_TOKEN_DISABLED. Read on every
   * upgrade, so a live change applies at once. AIMEAT_WS_QUERY_TOKEN, default true.
   */
  wsQueryToken: boolean;

  /**
   * The node's default for each account's "Ask me before my secret is sent to a new address for the
   * first time" (services/secret/host-ask-setting.ts). On: the first send of an owner's vault secret
   * that has no address yet, to an address chosen by code one of the owner's agents wrote or by a host
   * field such an agent set, asks the owner first, unless that agent holds secrets:manage. Off: it is
   * sent and the address is kept, as before the audit. An account's own choice wins over it. Read on
   * every such first send, so a live change applies at once. AIMEAT_SECRET_HOST_ASK_DEFAULT, default
   * true (secaudit2026oct22; Jouni, 2026-10-25).
   */
  secretHostAskDefault: boolean;

  /**
   * The largest secret one share may hold, in bytes (services/secret-shares/rules.ts): a key, a
   * password, a configuration, a certificate, a service-account file. The share row holds its
   * content and is read in one piece, so the ceiling is 25 MB. Read on every deposit, so a live
   * change applies at once. AIMEAT_SECRET_SHARE_MAX_BYTES, default 1048576 (1 MB).
   */
  secretShareMaxBytes: number;

  /**
   * Whether a deposited secret is checked with the service it belongs to (services/secret-shares/
   * check.ts): one call to that service's fixed account address with the secret, to learn whether it
   * works and which account it opens. Off: no such call is made and shares carry no check.
   * AIMEAT_SECRET_SHARE_CHECK, default true.
   */
  secretShareCheck: boolean;

  /**
   * Whether a request body that does not match openapi.yaml is refused (middleware/openapi-body-guard.ts,
   * data/openapi-body-modes.ts). enforce: every route with a JSON body schema in the contract answers
   * such a body 400 VALIDATION_ERROR naming the field, just before the route's handler and after its
   * own middleware, for a caller with a session; the exempt routes are observed. observe: nothing is refused, a mismatch is logged and
   * counted. Read on every request, so a live change applies at once. AIMEAT_REQUEST_BODY_CHECK,
   * default enforce.
   */
  requestBodyCheck: BodyCheckMode;
}

/**
 * Defaults, read from the environment.
 *
 * Both are ON out of the box, and both are BOUNDED out of the box, because the volume through
 * either is chosen by whoever is attacking rather than by this node. An unbounded log is a way to
 * fill an operator's disk from the outside, and an unbounded delay is a way to hold every socket.
 *
 * The tarpit numbers say: two refusals cost nothing, so a mistyped password is not punished; each
 * one after that adds four seconds, to a ceiling of thirty; and past twelve the door stops holding
 * the connection at all and answers 429 with a Retry-After, which is cheap for us and final for
 * them. A penalty decays after fifteen quiet minutes, so nobody is locked out of their own account
 * by an attacker who shares their office address.
 */
export function securityDoorDefaults(): SecurityDoorConfig {
  return {
    authLogPath: process.env.AIMEAT_AUTH_LOG_PATH ?? './data/auth-failures.log',
    authLogMaxBytes: parseInt(process.env.AIMEAT_AUTH_LOG_MAX_BYTES ?? '5242880', 10),
    siemSyslog: process.env.AIMEAT_SIEM_SYSLOG ?? '',
    siemOtlpUrl: process.env.AIMEAT_SIEM_OTLP_URL ?? '',
    siemEvents: process.env.AIMEAT_SIEM_EVENTS ?? '',
    siemFormat: process.env.AIMEAT_SIEM_FORMAT ?? 'aimeat',
    siemWebhookUrl: process.env.AIMEAT_SIEM_WEBHOOK_URL ?? '',
    siemWebhookSecret: process.env.AIMEAT_SIEM_WEBHOOK_SECRET ?? '',
    loginTarpitEnabled: process.env.AIMEAT_LOGIN_TARPIT_ENABLED !== 'false',
    loginTarpitFreeFailures: parseInt(process.env.AIMEAT_LOGIN_TARPIT_FREE ?? '2', 10),
    loginTarpitStepMs: parseInt(process.env.AIMEAT_LOGIN_TARPIT_STEP_MS ?? '4000', 10),
    loginTarpitMaxDelayMs: parseInt(process.env.AIMEAT_LOGIN_TARPIT_MAX_DELAY_MS ?? '30000', 10),
    loginTarpitBlockAfter: parseInt(process.env.AIMEAT_LOGIN_TARPIT_BLOCK_AFTER ?? '12', 10),
    loginTarpitWindowMs: parseInt(process.env.AIMEAT_LOGIN_TARPIT_WINDOW_MS ?? '900000', 10),
    loginTarpitMaxConcurrent: parseInt(process.env.AIMEAT_LOGIN_TARPIT_MAX_CONCURRENT ?? '50', 10),
    adminSetupOpenAfterFirstOperator: process.env.AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR === 'true',
    ownerKeyLogin: process.env.AIMEAT_OWNER_KEY_LOGIN !== 'false' && !versionAtLeast(getSoftwareVersion(), OWNER_KEY_LOGIN_REMOVED_IN),
    wsQueryToken: process.env.AIMEAT_WS_QUERY_TOKEN !== 'false' && !versionAtLeast(getSoftwareVersion(), WS_QUERY_TOKEN_REMOVED_IN),
    secretHostAskDefault: process.env.AIMEAT_SECRET_HOST_ASK_DEFAULT !== 'false',
    secretShareMaxBytes: parseInt(process.env.AIMEAT_SECRET_SHARE_MAX_BYTES ?? '1048576', 10),
    secretShareCheck: process.env.AIMEAT_SECRET_SHARE_CHECK !== 'false',
    requestBodyCheck: bodyCheckModeFrom(process.env.AIMEAT_REQUEST_BODY_CHECK),
  };
}
