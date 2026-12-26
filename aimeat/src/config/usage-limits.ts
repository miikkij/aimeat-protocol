/**
 * @file src/config/usage-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage limits that were numbers written in code until 2026-12-10, now tiers of
 *   `config.rateLimits` that the operator sets (rate_limits.* on the Config tab, AIMEAT_RL_* in the
 *   environment, aimeat_admin_config_set over MCP). Each tier keeps its window; the operator sets how
 *   many acts fit in it. The defaults are the numbers the code had.
 *
 *   WHY. On an organisation node an admin inviting colleagues was refused after 20 emailed invitations
 *   and 20 address lookups in ten minutes, and nothing on the node could raise either number. The same
 *   held for the per-account mail and message limits, the sign-in limits a whole office shares behind
 *   one address, and the per-minute limits on the workspace routes that an agent's bulk import reaches.
 *
 *   TWO KINDS OF CALLER.
 *   - A route limiter passes `usageLimitOptions(config, name, …)` to `rateLimit()`, which reads the
 *     numbers on every request, so a saved value takes effect at once. A route that had a multiple of
 *     the tier's number keeps that ratio (`factor`), so one setting moves a family of routes together.
 *   - A per-account limiter in a service has no config in hand (the message send limit has nine
 *     callers), so it reads `usageLimit(name)`: the tiers the running node registered with
 *     `useUsageLimits(config.rateLimits)` at boot (server-bootstrap/service-init.ts), or the defaults
 *     in a unit test that registered none. syncRateLimitTiers changes a tier's `max` in place, so a
 *     registered tier is always the live one.
 *
 *   A config without one of these tiers (a test fixture) gets the default, never a crash.
 * @structure USAGE_LIMIT_DEFAULTS · UsageLimitName · USAGE_LIMIT_SETTINGS · UsageLimitSettings ·
 *   usageLimitSettingsFromEnv(env) · usageLimitTiersFrom(settings) · UsageLimitTiers ·
 *   useUsageLimits(rateLimits) · usageLimit(name) · usageLimitOf(config, name) ·
 *   usageLimitOptions(config, name, opts)
 * @usage
 *   router.post('/v1/ghii/magic-link', rateLimit(usageLimitOptions(config, 'signInLink', { keyBy: 'ip' })), …);
 *   const { max, windowMs } = usageLimit('emailLookup');
 * @version-history
 *   2026-12-22 — rate_limits.invite_name: an organism's named invitations and direct adds have a count of
 *     their own, wide enough for a whole team at once (security review portion 37, F-cd8bb6df68).
 *   2026-12-15 — rate_limits.extension_ai_call: the AI calls one extension starts for one calling account
 *     in a minute (default 30, the default of the account's own allowance), counted apart from the
 *     installer's own allowance, which the installer still pays (u005 lead).
 *   v1.1.0 — 2026-12-15 — rate_limits.sign_in_link_recipient: sign-in links mailed to one address in an
 *     hour, whoever asks (default 10); the per-address limit alone let a client with many addresses
 *     flood one mailbox (security audit lead u004).
 *   v1.0.1 — 2026-12-11 — rate_limits.invite_email counts an access key's mail too (F-30ce4964ae).
 *   v1.0.0 — 2026-12-10 — Initial: thirteen limits move from code into settings, defaults unchanged.
 */
// The tier's shape, written here rather than imported: config-types.ts names these tiers in
// RateLimitsConfig, so importing from it would close an import cycle.
interface RateLimitTier { windowMs: number; max: number }

/** Each usage limit's window and its default number, the one the code had before it became a setting. */
export const USAGE_LIMIT_DEFAULTS = {
  /** Invitations sent by email (an organism's, an app's member list, an access key's mail), per account. */
  inviteEmail: { windowMs: 10 * 60_000, max: 20 },
  /** People invited to an organism by name or added to it directly, per account: a notice each, no mail. */
  inviteName: { windowMs: 10 * 60_000, max: 100 },
  /** Email addresses looked up, saved as a contact or invited as a contact, per account. */
  emailLookup: { windowMs: 10 * 60_000, max: 20 },
  /** Mail sent out through a connected account or the node's sender, per account. */
  mailSend: { windowMs: 60_000, max: 30 },
  /** Messages sent, every send route together, per account. */
  messageSend: { windowMs: 60_000, max: 30 },
  /** Invitation codes made for an organism, per caller. */
  inviteCode: { windowMs: 10 * 60_000, max: 30 },
  /** Contact handle lookups, per caller. */
  contactHandles: { windowMs: 10 * 60_000, max: 60 },
  /** Business id and VAT checks against the public registers, per owner. */
  companyRegister: { windowMs: 10 * 60_000, max: 10 },
  /** Companies made and verification statements given, per caller. */
  companies: { windowMs: 10 * 60_000, max: 10 },
  /** Invitations accepted, per network address for a visitor without a session. */
  inviteAccept: { windowMs: 10 * 60_000, max: 10 },
  /** Two-step sign-in, sign-in link and key credential steps, per network address. */
  signIn: { windowMs: 10 * 60_000, max: 20 },
  /** Sign-in links requested by email, per network address. */
  signInLink: { windowMs: 10 * 60_000, max: 5 },
  /** Sign-in links mailed to one address in an hour, whoever asks. */
  signInLinkRecipient: { windowMs: 60 * 60_000, max: 10 },
  /** Password reset requests, resets and account recoveries, per network address. */
  accountRecovery: { windowMs: 10 * 60_000, max: 3 },
  /** Workspace document, row, page and member writes over REST, per caller. */
  workspaceWrites: { windowMs: 60_000, max: 120 },
  /** AI calls an extension starts, per extension and calling account, apart from the installer's own allowance. */
  extensionAiCall: { windowMs: 60_000, max: 30 },
} as const satisfies Record<string, RateLimitTier>;

export type UsageLimitName = keyof typeof USAGE_LIMIT_DEFAULTS;

/**
 * Each usage limit as a setting: its config key, the tier it sets, its environment variable, its
 * place on the Config tab and the sentence the tab shows. services/config/internal/schema-rate-limits.ts makes
 * the rows from this list and services/config/rate-limit-sync.ts copies the keys into the tiers.
 */
export const USAGE_LIMIT_SETTINGS = [
  { key: 'rlInviteEmail', tier: 'inviteEmail', envVar: 'AIMEAT_RL_INVITE_EMAIL', dotPath: 'rate_limits.invite_email',
    description: 'Invitations one account may send by email in 10 minutes: an organism\'s, an app member list\'s and the access keys\' mails together. The person and their agents share the count (default 20)' },
  { key: 'rlInviteName', tier: 'inviteName', envVar: 'AIMEAT_RL_INVITE_NAME', dotPath: 'rate_limits.invite_name',
    description: 'People one account may invite to organisms by name, or add directly, in 10 minutes. No email is sent for these. The person and their agents share the count (default 100)' },
  { key: 'rlEmailLookup', tier: 'emailLookup', envVar: 'AIMEAT_RL_EMAIL_LOOKUP', dotPath: 'rate_limits.email_lookup',
    description: 'Email addresses one account may look up in 10 minutes. Saving a person by email and inviting a contact count too, because each answers whether the address has an account here (default 20)' },
  { key: 'rlMailSend', tier: 'mailSend', envVar: 'AIMEAT_RL_MAIL_SEND', dotPath: 'rate_limits.mail_send',
    description: 'Emails one account may send in a minute through a connected mail account or the node\'s sender (default 30)' },
  { key: 'rlMessageSend', tier: 'messageSend', envVar: 'AIMEAT_RL_MESSAGE_SEND', dotPath: 'rate_limits.message_send',
    description: 'Messages one account may send in a minute. A broadcast counts as one (default 30)' },
  { key: 'rlInviteCode', tier: 'inviteCode', envVar: 'AIMEAT_RL_INVITE_CODE', dotPath: 'rate_limits.invite_code',
    description: 'Invitation codes one person or agent may make for organisms in 10 minutes (default 30)' },
  { key: 'rlContactHandles', tier: 'contactHandles', envVar: 'AIMEAT_RL_CONTACT_HANDLES', dotPath: 'rate_limits.contact_handles',
    description: 'Contact handle lookups one person may make in 10 minutes (default 60)' },
  { key: 'rlCompanyRegister', tier: 'companyRegister', envVar: 'AIMEAT_RL_COMPANY_REGISTER', dotPath: 'rate_limits.company_register',
    description: 'Checks of a business id or VAT number against the public registers that one owner may start in 10 minutes. The verification lookup route allows three times this many calls (default 10)' },
  { key: 'rlCompanies', tier: 'companies', envVar: 'AIMEAT_RL_COMPANIES', dotPath: 'rate_limits.companies',
    description: 'Companies one person may create, and verification statements they may give, in 10 minutes. Verification proposals allow twice this many, and the name check twice this many in a minute (default 10)' },
  { key: 'rlInviteAccept', tier: 'inviteAccept', envVar: 'AIMEAT_RL_INVITE_ACCEPT', dotPath: 'rate_limits.invite_accept',
    description: 'Invitations accepted in 10 minutes from one network address when the person has no session yet. Raise it when many colleagues join from one office address. Opening an invitation allows three times this many in a minute (default 10)' },
  { key: 'rlSignIn', tier: 'signIn', envVar: 'AIMEAT_RL_SIGN_IN', dotPath: 'rate_limits.sign_in',
    description: 'Two-step sign-in, sign-in link and key credential steps in 10 minutes from one network address. A whole office behind one address shares this count (default 20)' },
  { key: 'rlSignInLink', tier: 'signInLink', envVar: 'AIMEAT_RL_SIGN_IN_LINK', dotPath: 'rate_limits.sign_in_link',
    description: 'Sign-in links requested by email in 10 minutes from one network address. Each one sends a mail, so keep it small; a whole office behind one address shares it (default 5)' },
  { key: 'rlSignInLinkRecipient', tier: 'signInLinkRecipient', envVar: 'AIMEAT_RL_SIGN_IN_LINK_RECIPIENT', dotPath: 'rate_limits.sign_in_link_recipient',
    description: 'Sign-in links mailed to one email address in an hour, whoever asks for them and from whichever network address. It keeps a person\'s mailbox from being flooded with links (default 10)' },
  { key: 'rlAccountRecovery', tier: 'accountRecovery', envVar: 'AIMEAT_RL_ACCOUNT_RECOVERY', dotPath: 'rate_limits.account_recovery',
    description: 'Password reset requests, password resets and account recoveries in 10 minutes from one network address, each counted on its own. Keep it small: these routes guard an account (default 3)' },
  { key: 'rlWorkspaceWrites', tier: 'workspaceWrites', envVar: 'AIMEAT_RL_WORKSPACE_WRITES', dotPath: 'rate_limits.workspace_writes',
    description: 'Workspace writes one person or agent may make in a minute over REST: document appends and sections, rows, section lists, suggestions and drafts. Raise it for an agent that imports in bulk. Page frames and opened marks allow twice this many; a new space, a space extension and a row restore half; a request for access to a workspace a quarter (default 120)' },
  { key: 'rlExtensionAiCall', tier: 'extensionAiCall', envVar: 'AIMEAT_RL_EXTENSION_AI_CALL', dotPath: 'rate_limits.extension_ai_call',
    description: 'AI calls one extension may start in a minute for one calling account. The installer still pays, but these calls do not count toward the installer\'s own AI call limit (rate_limits.openrouter), so another account that uses the extension cannot stop the installer\'s own chat (default 30)' },
] as const satisfies ReadonlyArray<{ key: string; tier: UsageLimitName; envVar: string; dotPath: string; description: string }>;

export type UsageLimitSettingKey = typeof USAGE_LIMIT_SETTINGS[number]['key'];

/** The usage limit settings on the config object: each tier's number, by its config key. */
export type UsageLimitSettings = { [K in UsageLimitSettingKey]: number };

/** Each setting's number from the environment: a whole number of at least 1, or the tier's default. */
export function usageLimitSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): UsageLimitSettings {
  const out = {} as Record<UsageLimitSettingKey, number>;
  for (const s of USAGE_LIMIT_SETTINGS) {
    const raw = env[s.envVar]?.trim();
    const n = raw ? Number(raw) : NaN;
    out[s.key] = Number.isInteger(n) && n >= 1 ? n : USAGE_LIMIT_DEFAULTS[s.tier].max;
  }
  return out;
}

/** The tiers `config.rateLimits` starts with: each default window with the setting's number. */
export function usageLimitTiersFrom(settings: UsageLimitSettings): Required<UsageLimitTiers> {
  const out = {} as Record<UsageLimitName, RateLimitTier>;
  for (const s of USAGE_LIMIT_SETTINGS) out[s.tier] = { windowMs: USAGE_LIMIT_DEFAULTS[s.tier].windowMs, max: settings[s.key] };
  return out;
}

/** The usage limit tiers of `config.rateLimits`. Optional, so a fixture without them still types. */
export type UsageLimitTiers = { [K in UsageLimitName]?: RateLimitTier };

// The tiers of the node this process runs. A second boot in one process (the multi-node E2E suites)
// registers its own, as the node context does with its services.
// process-local: nothing breaks; each process registers its own config's tiers at boot, and a saved setting reaches every process the way every other setting does.
let registered: UsageLimitTiers | null = null;

/** Register the running node's tiers. Called once at boot with `config.rateLimits`; null forgets them. */
export function useUsageLimits(rateLimits: UsageLimitTiers | null): void {
  registered = rateLimits;
}

/** The live tier for a service that has no config in hand: the registered one, or the default. */
export function usageLimit(name: UsageLimitName): RateLimitTier {
  return registered?.[name] ?? USAGE_LIMIT_DEFAULTS[name];
}

/** The tier of this config, or the default when the config has none (a test fixture). */
export function usageLimitOf(config: { rateLimits?: unknown }, name: UsageLimitName): RateLimitTier {
  return (config.rateLimits as UsageLimitTiers | undefined)?.[name] ?? USAGE_LIMIT_DEFAULTS[name];
}

/**
 * What a route passes to `rateLimit()`: a function that answers the tier's numbers on each request.
 * `factor` keeps a route that had a multiple of the tier's number at that multiple (a read route at
 * three times its write route's number); `windowMs` gives such a route its own window.
 */
export function usageLimitOptions(
  config: { rateLimits?: unknown },
  name: UsageLimitName,
  opts: { factor?: number; windowMs?: number; keyBy?: 'auto' | 'ip' } = {},
): () => { windowMs: number; max: number; keyBy?: 'auto' | 'ip' } {
  const factor = opts.factor ?? 1;
  return () => {
    const tier = usageLimitOf(config, name);
    return {
      windowMs: opts.windowMs ?? tier.windowMs,
      max: Math.max(1, Math.round(tier.max * factor)),
      ...(opts.keyBy ? { keyBy: opts.keyBy } : {}),
    };
  };
}
