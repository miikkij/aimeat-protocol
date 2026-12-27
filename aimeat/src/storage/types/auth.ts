/**
 * @file src/storage/types/auth.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Auth, OAuth, device/eco authorization, consent, and identity-verification record types. Extracted from src/storage/interface.ts to satisfy max-file-lines.
 * @version-history
 *   v1.7.0 — 2026-12-23 — VerificationNonceRecord type `identity_proof`: a finished identity check waiting
 *     for its account holder (security review portion 44, F-1737fe346c).
 *   v1.7.0 — 2026-12-23 — TrustedIssuerRecord.credentialTypes (migration 0178; security review portion
 *     51, F-64acf4a30d).
 *   v1.6.0 — 2026-12-15 — OAuthRefreshTokenRecord.grantId: the MCP OAuth grant a refresh token belongs
 *     to, so a revoke or a reused rotated token ends the whole grant (migration 0168).
 *   v1.5.0 — 2026-12-13 — AppGrantRecord.approvedByPat and OAuthRefreshTokenRecord.approvedByPat: the
 *     access token whose session approved, so revoking that token ends the grant (migration 0163).
 *   v1.4.0 — 2026-11-02 — VerificationNonceRecord type `two_step_setup`: the setup token of a required
 *     two-step enrolment (services/sign-in/two-step-setup.ts).
 *   v1.3.0 — 2026-10-12 — ConsentRecord.scope is the reach `local` | `federation` | `auth`
 *     (utils/consent-reach.ts, Core 2026-11 AUTHZ-18); `private` and `dmz` are read as `local`.
 *   v1.2.0 — 2026-10-09 — VerificationNonceRecord type `login_second_factor`: the ticket an emailed
 *     sign-in link leaves when the account has two-step sign-in (routes/ghii/login-link-second-factor.ts).
 *   v1.1.0 — 2026-09-26 — AppGrantRecord.ownerAddedScopes: the words the owner added to a grant by
 *     hand, which the narrowing to the app's declaration keeps.
 *   v1.0.0 — 2026-07-13 — Extracted from src/storage/interface.ts (max-file-lines)
 */
import type { EcoDataAreaGrant } from './identity.js';
import type { ConsentReach } from '../../utils/consent-reach.js';
export interface OtkRecord {
  key: string;
  ownerGaii: string;
  action: string;         // 'write_memory' | 'post_board' | 'session' | 'initial' | 'register_agent'
  params: Record<string, unknown>;
  expiresAt: string;      // ISO timestamp; for initial OTKs, set to far-future until first use
  initial: boolean;       // true = timer starts on first use, not at creation
  used: boolean;
  usedAt: string | null;  // ISO timestamp of first use (grace window starts here)
  sessionId: string | null; // links OTKs to a session for inactivity timeout
  createdAt: string;
}

export interface OAuthClientRecord {
  clientId: string;           // primary key
  clientSecret: string;       // stored hashed (SHA-256)
  clientName: string;
  redirectUris: string[];
  createdAt: string;
}

export interface OAuthRefreshTokenRecord {
  tokenHash: string;          // primary key — SHA-256 of the raw refresh token
  clientId: string;
  gaii: string;
  owner: string;
  roles: string[];
  createdAt: string;
  /**
   * The personal access token whose session approved the MCP client on the consent page, or absent
   * for the person's own sign-in. A refresh mints nothing once that token is gone, and revoking it
   * deletes the row (services/owner/pat-approvals.ts, migration 0163).
   */
  approvedByPat?: string | null;
  /**
   * The grant this refresh token belongs to: one id from the code exchange, kept by every rotated
   * token of that sign-in and written on the access tokens they mint (`mcp_grant`). Absent on a row
   * written before 2026-12-15, which gets one at its next rotation (services/mcp/oauth-grant-lineage.ts,
   * migration 0168).
   */
  grantId?: string | null;
}

export interface OAuthApprovalRecord {
  clientId: string;           // compound key: clientId + gaii
  gaii: string;
  owner: string;
  scope: string;              // e.g. 'aimeat:full'
  approvedAt: string;
}

// App grant — a long-lived authorization issued to an in-page app so it can
// obtain agent tokens that resolve to the granting owner's GHII.
export interface AppGrantRecord {
  grantId: string;            // PK — e.g. "appgrant-<hex>"
  app: string;                // app identity, "owner/filename"
  appName: string;            // display name
  appOrigin: string;          // origin the app runs on (for display/redirect validation)
  owner: string;              // bare owner name who granted
  gaii: string;               // owner GHII (alice@node) the issued token resolves to
  scopes: string[];           // granted agent scopes (JSON array)
  /**
   * Ceiling on what this app may spend of its owner's money, in morsels, across the life of the
   * grant. `null` = no ceiling (the scope alone). A yes/no permission is a poor answer to "may this
   * app buy for me" — the useful answer is an amount, and it only became expressible once an app
   * could be named apart from its owner at all.
   */
  spendCapMorsels?: number | null;
  /** Spent so far under this grant, in morsels. Only moves when the app itself causes a charge. */
  spentMorsels?: number;
  /**
   * When the owner last narrowed this grant's scopes by hand (PATCH /v1/app-grants/:id). The boot
   * migration that writes the 2026-08-10 vocabulary onto old grants leaves a stamped grant alone:
   * a right the person took away must not come back at the next restart.
   */
  scopesFixedAt?: string | null;
  /**
   * Words the owner added to this grant by hand, beside what the app itself declares (the first is
   * `connections:read-through`, through POST /v1/app-grants/:grantId/read-through). A refresh and a
   * silent sign-in bring a grant down to the app's declaration; these words stay through that until
   * the owner takes them away. Always a subset of `scopes`.
   */
  ownerAddedScopes?: string[];
  /**
   * The personal access token whose session gave the current approval (POST
   * /v1/app-grants/authorize-consent), or null when the person approved it in another way. Revoking
   * that token revokes the grant (services/owner/pat-approvals.ts, migration 0163).
   */
  approvedByPat?: string | null;
  /**
   * When the owner themselves ended the whole grant (DELETE /v1/app-grants/:id), or null for any other
   * ending and for one from before 2026-12-26. The owner's own app then asks once at the next sign-in
   * (services/app/own-app-consent.ts, migration 0202).
   */
  endedByOwnerAt?: string | null;
  refreshTokenHash: string | null;  // SHA-256 of current refresh token; null once revoked
  createdAt: string;          // ISO
  lastUsedAt: string | null;  // ISO
  revoked: boolean;
}

export interface DeviceAuthorizationRecord {
  deviceCode: string;
  userCode: string;
  ownerName: string;
  agentName: string;
  displayName?: string;
  description?: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  /** What the approval GRANTED. Written when the owner approves; read back by the device-token poll. */
  scopes?: string[];
  /**
   * What the agent ASKED FOR at device-authorize time, which is a different claim from `scopes` and
   * is why it needs its own field. The request used to be read only by same-owner auto-approval and
   * dropped on the floor for everyone else, so the consent surfaces had nothing to show and an
   * approval that named no scopes fell back to the node default: an agent that asked for
   * `task:read`/`task:write` was connected with `memory:delete` instead and could not take work at
   * all. Undefined = the agent named nothing, which is not the same as an empty list.
   */
  requestedScopes?: string[];
  createdAt: string;
  expiresAt: string;
  lastPolledAt?: string;
  pollInterval: number;
  approvedBy?: string;
  /** Optional agent mode the requesting agent declared at device-authorize time. */
  mode?: 'autonomous' | 'interactive' | 'task-runner' | 'coordinator' | 'workstation';
  agentCredentials?: {
    gaii: string;
    privateKey: string;
    publicKey: string;
    token?: string;
    expires_at?: string;
  };
}

/**
 * EcoAuthorizationRecord — the pending "hello integration" handshake request for an ecosystem app,
 * a near-copy of DeviceAuthorizationRecord. Carries the eco-specific fields captured before approval
 * (app name, the TOFU-pinned publicKey, the requested scopes + data-area allowlist, the opaque
 * boundRef). On approval the GEAI credential is stashed in `appCredentials` for one-time pickup.
 */
export interface EcoAuthorizationRecord {
  deviceCode: string;
  userCode: string;
  ownerName: string;
  app: string;
  displayName?: string;
  description?: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  /** The app's verification key submitted at hello, pinned TOFU. */
  publicKey?: string;
  /** Scopes requested by the app (owner may narrow at approval). */
  scopes?: string[];
  /** Data-area allowlist requested by the app (owner may edit at approval). */
  dataAreas?: EcoDataAreaGrant[];
  /** Opaque ecosystem-side account reference, carried through to the binding record. */
  boundRef?: string;
  createdAt: string;
  expiresAt: string;
  lastPolledAt?: string;
  pollInterval: number;
  approvedBy?: string;
  /**
   * Static compatibility-validation result for the submitted manifest (connector profile §5). Set at
   * hello time when a manifest is provided. The owner approves a known-good integration; an approve is
   * blocked when this exists and `ok` is false.
   */
  validationResult?: {
    ok: boolean;
    checks: { name: string; ok: boolean; detail?: string }[];
    validatedAt: string;
  };
  /**
   * The capabilities declared in the submitted manifest (stored at hello, copied onto the
   * EcosystemAppRecord at approval). Lets the binding carry the capability contract forward.
   */
  capabilities?: { id: string; inputSchema?: Record<string, unknown>; outputSchema?: Record<string, unknown> }[];
  /** Optional automation hints from the manifest (schedulable capabilities + advisory sink + recommended agents). */
  automation?: {
    schedulable?: { id: string; produces?: string; produces_key?: string; cadences?: string[] }[];
    advisory_sink?: string;
    recommended_agents?: { name?: string; match_tags?: string[]; why: { fi: string; en: string } }[];
  };
  /** The app's OWN bilingual Markdown setup guide (stored at hello, copied onto the EcosystemApp at approval). */
  setup?: { fi: string; en: string };
  appCredentials?: {
    geai: string;
    /** The app's TOFU-pinned verification key (echoed back; the app already holds its private half). */
    publicKey: string;
    token?: string;
    expires_at?: string;
  };
}

export interface ConsentRecord {
  id: string;                 // UUID
  ownerGaii: string;          // Data owner (consent grantor)
  dataPattern: string;        // Glob-pattern: "profile.*.interests", "iot.*"
  recipient: string;          // "*" | GAII | "organism.{id}"
  purpose: string;            // Free-form: "discovery", "marketplace", "research"
  /** The reach (Core 2026-11 AUTHZ-18). A row written before 2026-10-12 may hold `private` or `dmz`; both providers read it as `local`. */
  scope: ConsentReach;
  expires: string | null;     // ISO 8601 or null (indefinite)
  status: 'active' | 'revoked' | 'expired';
  grantedAt: string;          // ISO timestamp
  revokedAt: string | null;   // ISO timestamp or null
  metadata?: Record<string, unknown>;  // Free-form metadata
}

/**
 * Filters for the consent roll-up. Every field narrows; omit all for the whole node.
 *
 * Deliberately the same shape as AiProvenanceFacetQuery: the compliance report asks both the same
 * question about the same window, and two filter vocabularies would make the two halves of one
 * report describe two different periods without saying so.
 */
export interface ConsentFacetQuery {
  /** Restrict to one account. Omit for every account on the node — see the repository doc comment. */
  ownerGhii?: string;
  /** ISO timestamp; grants made at or after it. */
  since?: string;
}

/** One distinct combination of what a grant says, and how many grants fall in it. */
export interface ConsentFacet {
  /** `active` | `revoked` | `expired`. */
  status: string;
  /** As stored: `local` | `federation` | `auth`, or `private` | `dmz` on a row written before 2026-10-12. */
  scope: string;
  /** `YYYY-MM-DD` of `grantedAt`. */
  day: string;
  count: number;
}

export interface ConsentAuditEntry {
  id: string;                 // UUID
  consentId: string;          // References ConsentRecord.id
  ownerGaii: string;          // Whose data was accessed
  accessorGaii: string;       // Who accessed the data
  memoryKey: string;          // Which key was read (or the consent dataPattern for grant/revoke)
  action: 'read' | 'list' | 'search' | 'grant' | 'revoke';  // What was done
  timestamp: string;          // ISO timestamp
  allowed: boolean;           // Did consent allow this? (always true for grant/revoke)
}

export interface EmailVerificationRecord {
  id: string;
  ownerName: string;
  emailHash: string;
  code: string;           // SHA-256 hash of 6-digit code
  purpose: 'registration' | 'login' | 'change' | 'password_reset' | 'account_recovery' | 'email_verification';
  status: 'pending' | 'verified' | 'expired';
  attempts: number;
  expiresAt: string;
  createdAt: string;
  verifiedAt: string | null;
}

// Phase 3.3 — Trusted Issuers
export interface TrustedIssuerRecord {
  id: string;
  name: string;
  url: string;
  publicKey: string;
  type: 'eudiw' | 'ftn' | 'w3c_vc' | 'custom';
  trusted: boolean;
  addedBy: string;
  createdAt: string;
  /** Which of its credentials prove who a person is (`vct`, or a type of `vc`); absent accepts all. */
  credentialTypes?: string[];
}

// Phase 3.3 — Verification Nonces (EUDIW/FTN state tracking)
//
// Also the pending-authorization store for OUTBOUND connections (TARGET-057). It is reused rather
// than duplicated because it already IS this primitive: a single-use value bound to a principal,
// carried across a provider redirect, with expiry sweeping (cleanExpiredNonces) already wired.
// A second table would have been a second sweeper and a second way to forget one.
export interface VerificationNonceRecord {
  id: string;
  owner: string;
  /** `mcp_connect` is a remote MCP server's OAuth round; `connect` is an outbound ACCOUNT's.
   *  `login_second_factor` is a spent sign-in link waiting for the account's TOTP code.
   *  `two_step_setup` is a checked sign-in waiting for a required two-step enrolment (services/sign-in/two-step-setup.ts).
   *  `identity_proof` is a finished identity check waiting for its account holder (services/account/identity-proof.ts). */
  type: 'eudiw' | 'ftn' | 'google_login' | 'casdoor_login' | 'entra_login' | 'saml_login' | 'connect' | 'mcp_connect'
    | 'login_second_factor' | 'two_step_setup' | 'identity_proof';
  state: string;
  /** OIDC nonce for the login types; the PKCE code_verifier for `connect`. */
  nonce: string;
  redirectUri: string;
  /**
   * Flow-specific JSON the callback needs and the URL must not carry. For `connect` that is the
   * provider, the instance and the mode: putting them in the redirect URL instead would let the
   * caller of the callback choose which provider their code is redeemed against.
   */
  payload?: string | null;
  createdAt: string;
  expiresAt: string;
}
