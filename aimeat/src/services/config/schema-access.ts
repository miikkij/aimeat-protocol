/**
 * @file src/services/config/schema-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Config-tab rows for signing in and the tokens it gives: how long access, refresh, agent
 *   and app tokens last, sign-in with Google, Microsoft Entra and Casdoor, the scopes an ecosystem app
 *   gets, same-owner agent approval and MCP scope enforcement. Until 2026-10-25 none of these had a row,
 *   so they were .env-and-restart only (the seeded backlog of check:config-coverage).
 *
 *   Stored in the database. The token lifetimes and the app and agent rules take effect at once: the
 *   code reads them on every use. The three sign-in providers take effect at the next start (`applies:
 *   'restart'`), because their clients are built when the routes are mounted. A sign-in secret is
 *   stored encrypted with the node key (config-at-rest.ts) and shown only as whether it is set.
 *   MCP scope enforcement is immutable:
 *   switching it off makes every agent's scopes advisory, which whoever runs the node decides.
 * @structure ACCESS_CONFIG_FIELDS
 * @version-history
 *   v1.7.0 — 2026-12-02 — auth.sign_in_band (at most 24 characters), auth.sign_in_band_background and
 *     auth.sign_in_band_text_color (#RRGGBB) and auth.sign_in_band_image (a path on this node), mutable:
 *     the vertical band beside the sign-in dialog that names the server, read on every load of
 *     /v1/libs/aimeat-auth.js. With neither a word nor a picture there is no band.
 *   v1.6.2 — 2026-11-26 — agents.operator_services says that an entry's description is required.
 *   v1.6.1 — 2026-11-26 — agents.operator_services is `jsonList`, so the Config tab edits it as JSON.
 *   v1.6.0 — 2026-11-26 — agents.operator_services (AIMEAT_OPERATOR_SERVICES, a JSON list, default none),
 *     mutable: the outside services every account gets an agent of (config/operator-services.ts). A
 *     refused entry is answered with the field it is in (`refusalFor`).
 *   v1.5.1 — 2026-11-15 — auth.password_sign_in names the operators' password a fallback, not a way in.
 *   v1.5.0 — 2026-11-11 — auth.sign_in_title_{en,fi,es} and auth.sign_in_line_{en,fi,es}, mutable: the
 *     sign-in dialog's headline and line per language, read on every load of /v1/libs/aimeat-auth.js.
 *   2026-11-04 — The sign-in policy rows and mcp.capability_use_approval carry `aiMayOnlyTighten`: the order
 *     of their values and the refusal an AI gets for a looser one, worded as before (codebase analysis
 *     2026-11-03, item B4).
 *   v1.4.0 — 2026-11-03 — mcp.capability_use_approval (AIMEAT_MCP_CAPABILITY_USE_APPROVAL: off, operators,
 *     ask; default operators), mutable, read on every call. A change that loosens it is refused to an AI
 *     credential (services/mcp-client/capability-use-setting.ts, asked by config-admin-view.ts).
 *     secaudit2026nov02d round 13b.
 *   v1.3.0 — 2026-11-02 — auth.sign_in_lockout (AIMEAT_SIGN_IN_LOCKOUT: off, on), off by default (Jouni, 08.02).
 *   v1.2.0 — 2026-11-02 — auth.two_step_required (AIMEAT_TWO_STEP_REQUIRED: off, operators, everyone) and
 *     auth.password_sign_in (AIMEAT_PASSWORD_SIGN_IN: on, operators, off), mutable, read on every
 *     sign-in. A change that weakens either is refused to an AI credential, and password_sign_in=off is
 *     refused while no operator has a passkey or an identity provider link (services/sign-in-policy.ts,
 *     asked by config-admin-view.ts).
 *   v1.1.0 — 2026-10-26 — mcp.task_after_ms (AIMEAT_MCP_TASK_AFTER_MS, default 10000, 0 = at once), mutable:
 *     when a tool call of a client that declares the MCP Tasks extension answers with a task
 *     (mcp/tasks-extension.ts). Read on every call, so a change takes effect at once.
 *   v1.0.0 — 2026-10-25 — Initial.
 */
// Typed by the keys alone, not AimeatConfig, which would close an import cycle through
// config-types.ts; config-schema.ts checks each key against AimeatConfig where it spreads the rows.
import type { ConfigFieldShape, TightenOnly } from './field-def.js';
import { isEmptyOrHttpUrl, oneOf } from './schema-validators.js';
import { TWO_STEP_REQUIRED_VALUES, PASSWORD_SIGN_IN_VALUES, SIGN_IN_LOCKOUT_VALUES, BAND_COLOR_RE, BAND_IMAGE_RE } from '../../config/types-account-security.js';
import { MCP_CAPABILITY_USE_APPROVAL_VALUES, CAPABILITY_USE_APPROVAL_LABEL } from '../../config/types-agent-access.js';
import { isOperatorServiceList, operatorServiceProblem } from '../../config/operator-services.js';

/**
 * The sign-in policy (services/sign-in-policy.ts): an AI may only make these stricter, and the three are
 * judged as one group, so in a request that weakens two of them the first in the request is answered.
 */
const signInPolicy = (path: string, order: readonly string[]): TightenOnly => ({
  order, group: 'sign-in policy',
  refusal: (from, to) => ({ message: `Changing ${path} from ${from} to ${to} makes signing in to this server less safe, so an AI does not make it. The operator makes it on the admin Config page, signed in themselves.` }),
});

/** agents.operator_stop_all: on gives the operator a power over every person's agents, so an AI switches it off only. */
const OPERATOR_STOP_ALL_TIGHTEN: TightenOnly = {
  order: [],
  loosens: (from, to) => from !== true && to === true,
  refusal: () => ({
    details: { setting: 'agents.operator_stop_all', from: false, to: true },
    message: 'Switching agents.operator_stop_all on lets the operator stop every agent of every account on this server, so an AI does not make that change. '
      + 'The operator makes it on the admin Config page, signed in themselves, and every owner then sees that it is on. An AI may still switch it off.',
  }),
};

/** mcp.capability_use_approval (services/mcp-client/capability-use-setting.ts): a looser value asks fewer people. */
const CAPABILITY_USE_APPROVAL_TIGHTEN: TightenOnly = {
  order: MCP_CAPABILITY_USE_APPROVAL_VALUES,
  refusal: (from, to) => ({
    details: { setting: 'mcp.capability_use_approval', from, to },
    message: `The setting "${CAPABILITY_USE_APPROVAL_LABEL}" decides who is asked before another account's tool acts as a person `
      + `on a server where each person signs in with their own account. Changing it from ${from} to ${to} asks fewer people, `
      + 'so an AI does not make that change. The node\'s operator makes it signed in themselves, under Admin, Config. '
      + 'An AI may make it stricter: from off to operators, or from operators to ask.',
  }),
};

const whole = (min: number) => (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= min;
const bool = (v: unknown): boolean => typeof v === 'boolean';
const text = (v: unknown): boolean => typeof v === 'string';
/** A list row that may be empty: every entry a non-empty word with no comma in it. */
const words = (v: unknown): boolean => Array.isArray(v) && v.every(s => typeof s === 'string' && s.trim() !== '' && !s.includes(','));

type AccessKey = 'accessTtlSeconds' | 'refreshIdleDays' | 'refreshAbsoluteDays' | 'refreshGraceMs' | 'agentJwtTtlSeconds'
  | 'ecoJwtTtlSeconds' | 'googleOAuthEnabled' | 'googleOAuthClientId' | 'googleOAuthClientSecret' | 'googleOAuthRedirectUri'
  | 'entraOAuthEnabled' | 'entraOAuthTenant' | 'entraOAuthClientId' | 'entraOAuthClientSecret' | 'entraOAuthRedirectUri'
  | 'casdoorOAuthEnabled' | 'casdoorOAuthEndpoint' | 'casdoorOAuthClientId' | 'casdoorOAuthClientSecret' | 'casdoorOAuthRedirectUri'
  | 'defaultEcoScopes' | 'maxEcoScopes' | 'sameOwnerAutoApprove' | 'agentOperatorAnchors' | 'agentMandates' | 'agentMandateMaxDays' | 'operatorServices' | 'operatorStopAll' | 'mcpEnforceScopes' | 'mcpTaskAfterMs'
  | 'mcpCapabilityUseApproval' | 'twoStepRequired' | 'passwordSignIn' | 'signInLockout'
  | 'signInTitleEn' | 'signInTitleFi' | 'signInTitleEs' | 'signInLineEn' | 'signInLineFi' | 'signInLineEs'
  | 'signInBand' | 'signInBandBackground' | 'signInBandTextColor' | 'signInBandImage';

/** A band colour: #RRGGBB. */
const bandColor = (v: unknown): boolean => typeof v === 'string' && BAND_COLOR_RE.test(v);
/** The band's picture: empty, or a path on this node (BAND_IMAGE_RE). */
const bandImage = (v: unknown): boolean => typeof v === 'string' && (v === '' || BAND_IMAGE_RE.test(v));

/** The band's word: one line of at most 24 characters, no control characters; empty shows no band. */
const bandText = (v: unknown): boolean => typeof v === 'string' && v.trim().length <= 24
  && Array.from(v).every((ch) => { const c = ch.codePointAt(0) ?? 0; return c >= 0x20 && c !== 0x7f; });

/** A sign-in dialog text: plain text on one line, at most 200 characters; empty keeps the built-in one. */
const dialogText = (v: unknown): boolean => typeof v === 'string' && v.length <= 200 && !/[\r\n]/.test(v);
/** The six dialog-text rows: the headline and its line, per language the node ships. */
const DIALOG_TEXT_ROWS = (['En', 'Fi', 'Es'] as const).flatMap((lang) => {
  const name = { En: 'English', Fi: 'Finnish', Es: 'Spanish' }[lang];
  const tag = lang.toLowerCase();
  return [
    { key: `signInTitle${lang}` as AccessKey, dotPath: `auth.sign_in_title_${tag}`, envVar: `AIMEAT_SIGN_IN_TITLE_${lang.toUpperCase()}`, type: 'string' as const, validate: dialogText, immutable: false,
      description: `The ${name} headline of the sign-in dialog when it opens to sign in, for example "Sign in to the store". Empty shows the built-in headline. At most 200 characters` },
    { key: `signInLine${lang}` as AccessKey, dotPath: `auth.sign_in_line_${tag}`, envVar: `AIMEAT_SIGN_IN_LINE_${lang.toUpperCase()}`, type: 'string' as const, validate: dialogText, immutable: false,
      description: `The ${name} line under that headline, for example "Write the email address you ordered with". Empty shows the built-in line. At most 200 characters` },
  ];
});

export const ACCESS_CONFIG_FIELDS: ConfigFieldShape<AccessKey>[] = [
  // ── Token lifetimes ──
  { key: 'accessTtlSeconds', dotPath: 'auth.access_ttl_seconds', envVar: 'AIMEAT_ACCESS_TTL', type: 'number', validate: whole(1), immutable: false, description: 'How long a person\'s access token lasts, in seconds, before the refresh token renews it (default 900)', range: '60-86400' },
  { key: 'refreshIdleDays', dotPath: 'auth.refresh_idle_days', envVar: 'AIMEAT_REFRESH_IDLE_DAYS', type: 'number', validate: whole(1), immutable: false, description: 'Days a sign-in stays valid without use (default 30)', range: '1-365' },
  { key: 'refreshAbsoluteDays', dotPath: 'auth.refresh_absolute_days', envVar: 'AIMEAT_REFRESH_ABSOLUTE_DAYS', type: 'number', validate: whole(1), immutable: false, description: 'Days a sign-in stays valid at most, however often it is used (default 90)', range: '1-3650' },
  { key: 'refreshGraceMs', dotPath: 'auth.refresh_grace_ms', envVar: 'AIMEAT_REFRESH_GRACE_MS', type: 'number', validate: whole(0), immutable: false, description: 'Milliseconds a replaced refresh token still works, for two tabs renewing at once (default 60000)', range: '0-600000' },
  { key: 'agentJwtTtlSeconds', dotPath: 'auth.agent_jwt_ttl_seconds', envVar: 'AIMEAT_AGENT_JWT_TTL', type: 'number', validate: whole(1), immutable: false, description: 'How long an agent\'s token lasts, in seconds (default 7776000, 90 days)', range: '60-31536000' },
  { key: 'ecoJwtTtlSeconds', dotPath: 'auth.eco_jwt_ttl_seconds', envVar: 'AIMEAT_ECO_JWT_TTL', type: 'number', validate: whole(1), immutable: false, description: 'How long an ecosystem app\'s token lasts, in seconds (default 7776000, 90 days)', range: '60-31536000' },

  // ── Which sign-ins a person may use (services/sign-in-policy.ts) ──
  { key: 'twoStepRequired', dotPath: 'auth.two_step_required', envVar: 'AIMEAT_TWO_STEP_REQUIRED', type: 'string', ...oneOf(...TWO_STEP_REQUIRED_VALUES), aiMayOnlyTighten: signInPolicy('auth.two_step_required', TWO_STEP_REQUIRED_VALUES), immutable: false, description: 'Who must use two-step sign-in: off (nobody is made to), operators (accounts with the operator role) or everyone. A password or emailed-link sign-in of such an account without a code app set up asks the person to set one up before it opens. A passkey and a sign-in through an identity provider count as two-step. A signed-in session of such an account with no code app, passkey or identity provider link ends at its next renewal, so the person signs in again and sets it up. An AI cannot lower it' },
  { key: 'passwordSignIn', dotPath: 'auth.password_sign_in', envVar: 'AIMEAT_PASSWORD_SIGN_IN', type: 'string', ...oneOf(...PASSWORD_SIGN_IN_VALUES), aiMayOnlyTighten: signInPolicy('auth.password_sign_in', PASSWORD_SIGN_IN_VALUES), immutable: false, description: 'Who may sign in with a password: on (everyone), operators (only accounts with the operator role, as a fallback when the other sign-in methods fail) or off (nobody: people use a passkey, the organisation\'s sign-in or an emailed sign-in link). Off and operators also refuse a new password: password registration, invitations with a password, and password reset. Off is refused while no operator has a passkey or an identity provider link. An AI cannot open it wider' },
  { key: 'signInLockout', dotPath: 'auth.sign_in_lockout', envVar: 'AIMEAT_SIGN_IN_LOCKOUT', type: 'string', ...oneOf(...SIGN_IN_LOCKOUT_VALUES), aiMayOnlyTighten: signInPolicy('auth.sign_in_lockout', SIGN_IN_LOCKOUT_VALUES), immutable: false, description: 'Whether wrong passwords and wrong two-step codes lock an account for a while: off (default, nothing is counted and nobody is locked out) or on (AIMEAT_PASSWORD_LOCKOUT_ATTEMPTS and _MINUTES, AIMEAT_TOTP_MAX_FAILED and AIMEAT_TOTP_LOCKOUT_SECONDS then decide when and how long). A lock also lets anyone who knows a username keep its owner out; with it off, the per-address delay and the login rate limit bound guessing. An AI cannot switch it off' },

  // ── What the sign-in dialog says (sdk-libs/auth/modal.js, carried in the aimeat-auth prelude) ──
  ...DIALOG_TEXT_ROWS,
  { key: 'signInBand', dotPath: 'auth.sign_in_band', envVar: 'AIMEAT_SIGN_IN_BAND', type: 'string', validate: bandText, immutable: false,
    description: 'The word on a vertical band at the left of the sign-in dialog, so a person sees at once which server they sign in to, for example DEMO, STORE or the organisation\'s name. Shown in capitals, the letters one under the other and sized to the band\'s height. Empty with no picture (default) shows no band. At most 24 characters' },
  { key: 'signInBandBackground', dotPath: 'auth.sign_in_band_background', envVar: 'AIMEAT_SIGN_IN_BAND_BACKGROUND', type: 'string', validate: bandColor, immutable: false,
    description: 'The band\'s background colour as #RRGGBB (default #1A1A2E). With a picture it fills what the picture leaves, so give it the picture\'s own ground colour' },
  { key: 'signInBandTextColor', dotPath: 'auth.sign_in_band_text_color', envVar: 'AIMEAT_SIGN_IN_BAND_TEXT_COLOR', type: 'string', validate: bandColor, immutable: false,
    description: 'The colour of the band\'s letters as #RRGGBB (default #FFFFFF). Pick one that stands out from the background' },
  { key: 'signInBandImage', dotPath: 'auth.sign_in_band_image', envVar: 'AIMEAT_SIGN_IN_BAND_IMAGE', type: 'string', validate: bandImage, immutable: false,
    description: 'A picture the band shows in place of the letters: a path on this server, such as /img/sign-in-band/demo-ink.jpg or /img/sign-in-band/store-neon.jpg, which every server has, or a public file at /v1/pub/<owner>/<key>. Browsers keep a picture for up to 7 days, so a changed picture gets a new name. The whole picture is shown and the background colour fills the rest; about 280 by 1344 pixels fills the band. The word is then what a screen reader says and what a phone shows. Empty (default) shows the letters' },

  // ── Sign in with Google ──
  { key: 'googleOAuthEnabled', dotPath: 'auth.google_enabled', envVar: 'AIMEAT_GOOGLE_OAUTH_ENABLED', type: 'boolean', validate: bool, immutable: false, applies: 'restart', description: 'Offer "Sign in with Google"' },
  { key: 'googleOAuthClientId', dotPath: 'auth.google_client_id', envVar: 'AIMEAT_GOOGLE_OAUTH_CLIENT_ID', type: 'string', validate: text, immutable: false, applies: 'restart', description: 'Google sign-in client id (NOT the client of the Google connection for Gmail and YouTube)' },
  { key: 'googleOAuthClientSecret', dotPath: 'auth.google_client_secret', envVar: 'AIMEAT_GOOGLE_OAUTH_CLIENT_SECRET', type: 'string', validate: text, immutable: false, applies: 'restart', description: 'Google sign-in client secret (secret)', adminDisplay: 'configured' },
  { key: 'googleOAuthRedirectUri', dotPath: 'auth.google_redirect_uri', envVar: 'AIMEAT_GOOGLE_OAUTH_REDIRECT_URI', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, applies: 'restart', description: 'Address Google returns to after sign-in. Empty derives it from the node address' },

  // ── Sign in with Microsoft Entra ──
  { key: 'entraOAuthEnabled', dotPath: 'auth.entra_enabled', envVar: 'AIMEAT_ENTRA_OAUTH_ENABLED', type: 'boolean', validate: bool, immutable: false, applies: 'restart', description: 'Offer "Sign in with Microsoft"' },
  { key: 'entraOAuthTenant', dotPath: 'auth.entra_tenant', envVar: 'AIMEAT_ENTRA_OAUTH_TENANT', type: 'string', validate: v => typeof v === 'string' && /^[A-Za-z0-9.-]{1,128}$/.test(v), immutable: false, applies: 'restart', description: 'Entra directory: common, organizations, consumers, or a directory id or domain (default common)' },
  { key: 'entraOAuthClientId', dotPath: 'auth.entra_client_id', envVar: 'AIMEAT_ENTRA_OAUTH_CLIENT_ID', type: 'string', validate: text, immutable: false, applies: 'restart', description: 'Entra sign-in app (client) id (NOT the app of the Outlook connection)' },
  { key: 'entraOAuthClientSecret', dotPath: 'auth.entra_client_secret', envVar: 'AIMEAT_ENTRA_OAUTH_CLIENT_SECRET', type: 'string', validate: text, immutable: false, applies: 'restart', description: 'Entra sign-in client secret (secret)', adminDisplay: 'configured' },
  { key: 'entraOAuthRedirectUri', dotPath: 'auth.entra_redirect_uri', envVar: 'AIMEAT_ENTRA_OAUTH_REDIRECT_URI', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, applies: 'restart', description: 'Address Microsoft returns to after sign-in. Empty derives it from the node address' },

  // ── Sign in with Casdoor ──
  { key: 'casdoorOAuthEnabled', dotPath: 'auth.casdoor_enabled', envVar: 'AIMEAT_CASDOOR_OAUTH_ENABLED', type: 'boolean', validate: bool, immutable: false, applies: 'restart', description: 'Offer sign-in through a Casdoor server' },
  { key: 'casdoorOAuthEndpoint', dotPath: 'auth.casdoor_endpoint', envVar: 'AIMEAT_CASDOOR_OAUTH_ENDPOINT', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, applies: 'restart', description: 'Address of the Casdoor server' },
  { key: 'casdoorOAuthClientId', dotPath: 'auth.casdoor_client_id', envVar: 'AIMEAT_CASDOOR_OAUTH_CLIENT_ID', type: 'string', validate: text, immutable: false, applies: 'restart', description: 'Casdoor application client id' },
  { key: 'casdoorOAuthClientSecret', dotPath: 'auth.casdoor_client_secret', envVar: 'AIMEAT_CASDOOR_OAUTH_CLIENT_SECRET', type: 'string', validate: text, immutable: false, applies: 'restart', description: 'Casdoor application client secret (secret)', adminDisplay: 'configured' },
  { key: 'casdoorOAuthRedirectUri', dotPath: 'auth.casdoor_redirect_uri', envVar: 'AIMEAT_CASDOOR_OAUTH_REDIRECT_URI', type: 'string', validate: isEmptyOrHttpUrl, immutable: false, applies: 'restart', description: 'Address Casdoor returns to after sign-in. Empty derives it from the node address' },

  // ── Ecosystem apps and agents ──
  { key: 'defaultEcoScopes', dotPath: 'scopes.default_eco_scopes', envVar: 'AIMEAT_DEFAULT_ECO_SCOPES', type: 'object', list: true, validate: words, immutable: false, description: 'Permissions an ecosystem app gets when its request names none (default memory:read, memory:write, organism:read)' },
  { key: 'maxEcoScopes', dotPath: 'scopes.max_eco_scopes', envVar: 'AIMEAT_MAX_ECO_SCOPES', type: 'object', list: true, validate: words, immutable: false, description: 'The most an ecosystem app may be granted; * allows any permission the owner approves' },
  { key: 'sameOwnerAutoApprove', dotPath: 'agents.same_owner_auto_approve', envVar: 'AIMEAT_SAME_OWNER_AUTO_APPROVE', type: 'boolean', validate: bool, immutable: false, description: 'An agent connected by its own owner, or by one of the owner\'s agents, is approved without a second press. Never across owners, never with more permissions' },
  { key: 'agentOperatorAnchors', dotPath: 'agents.operator_anchors', envVar: 'AIMEAT_AGENT_OPERATOR_ANCHORS', type: 'boolean', validate: bool, immutable: true, description: 'The operator may give a person\'s connector its anchor and move that person\'s named agents onto their own key (POST /v1/admin/owners/{name}/connector-anchor and /agents/migrate), without the person signing in. For a server whose operator also runs the person\'s connector, such as a place bought from the store. Each act is written to the person\'s account history. Off by default. Set by whoever runs the node, in the environment' },
  { key: 'agentMandates', dotPath: 'agents.mandates', envVar: 'AIMEAT_AGENT_MANDATES', type: 'boolean', validate: bool, immutable: false, description: 'Agent mandates: a person may have this server sign a statement of what their agent may do, in whose name, within which limit and until when, for a counterparty to check at a public address. Off: none is made or shown, and the ones already made can still be checked and withdrawn' },
  { key: 'agentMandateMaxDays', dotPath: 'agents.mandate_max_days', envVar: 'AIMEAT_AGENT_MANDATE_MAX_DAYS', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 3650, immutable: false, description: 'The longest time an agent mandate may be valid, in days (default 365). Every mandate has an end date', range: '1-3650' },
  { key: 'operatorServices', dotPath: 'agents.operator_services', envVar: 'AIMEAT_OPERATOR_SERVICES', type: 'object', jsonList: true, validate: isOperatorServiceList, refusalFor: operatorServiceProblem, immutable: false, description: 'Outside services every person of this node gets an agent of, without approving it: a JSON list of at most 8 entries {id, display_name, description, credential_agent, scopes, write_prefixes, enabled}. description is required, 20 to 300 characters in the operator\'s own words: what the service does for a person and why it is on, which each person reads as the one explanation of the agent. An entry with memory:write-as-owner names write_prefixes, the 1 to 8 key prefixes under which its agent writes as the person, and nothing else. id is the agent name each person gets; credential_agent is the name of an operator\'s agent that holds operator:service-provision and asks for those agents; scopes are ordinary permissions inside the node\'s maximum, never a wildcard and never a permission each person gives themselves. A person sees the agent marked as set by the operator, is told once, and can turn it off for themselves; their choice is kept. Removing an entry or setting enabled to false removes every agent it made; what they wrote stays with each person. Empty: none' },
  { key: 'operatorStopAll', dotPath: 'agents.operator_stop_all', envVar: 'AIMEAT_OPERATOR_STOP_ALL', type: 'boolean', validate: bool, aiMayOnlyTighten: OPERATOR_STOP_ALL_TIGHTEN, immutable: false, description: 'The operator may stop every agent on this server at once, and run a drill of it: no agent starts new work until the operator starts them again, signed in themselves. Each stop and each drill is written to the operator\'s action log, to the Security page as an incident, and to the SIEM export. Every owner sees on their Agent status page whether this is on. Off by default: an owner stops their own agents, the lead of a shared place stops the agents\' work in that place, and the operator stops another person\'s agents only by closing the account. Switch it on for an organisation\'s own server; leave it off on a server that many unrelated people share. An AI cannot switch it on' },
  { key: 'mcpEnforceScopes', dotPath: 'mcp.enforce_scopes', envVar: 'AIMEAT_MCP_ENFORCE_SCOPES', type: 'boolean', validate: bool, immutable: true, description: 'Refuse an MCP tool an agent holds no permission for. Off only logs the call, so every agent can use every tool. Set by whoever runs the node, in the environment' },
  { key: 'mcpCapabilityUseApproval', dotPath: 'mcp.capability_use_approval', envVar: 'AIMEAT_MCP_CAPABILITY_USE_APPROVAL', type: 'string', ...oneOf(...MCP_CAPABILITY_USE_APPROVAL_VALUES), aiMayOnlyTighten: CAPABILITY_USE_APPROVAL_TIGHTEN, immutable: false, description: 'Whether a capability another account published asks first when it runs a tool on an MCP server where each person signs in with their own account, where it acts as the person who uses it. ask: the first use of every other account\'s capability asks that person once, with one press; it costs a press for each new one, the operator\'s own included. operators (default): a capability of an account with the operator role runs without asking and every other account\'s asks once; the operator already holds every right on the node, so this gives no protection away. off: nothing asks, and another account\'s capability runs on the person\'s own sign-in there; it costs the person their say over which tool acts as them. Read on every call. An AI cannot lower it' },
  { key: 'mcpTaskAfterMs', dotPath: 'mcp.task_after_ms', envVar: 'AIMEAT_MCP_TASK_AFTER_MS', type: 'number', validate: v => whole(0)(v) && (v as number) <= 600000, immutable: false, description: 'A tool call from an AI client that supports MCP tasks and runs longer than this many milliseconds answers at once with a task the client checks later (0 = every such call)', range: '0-600000' },
];
