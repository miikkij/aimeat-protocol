/**
 * @file src/services/owner/secrets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's secrets vault, as ONE implementation. Every door — the three REST
 *   routes, the three MCP tools on the node surface, the three on the connector, the CLI dispatch —
 *   calls these functions, so the name rule, the envelope, the 4 kB ceiling and the refusal words
 *   are written once. A tool that reached `storage.setSecret` itself would be a second
 *   implementation of a credential store, which is the one place this codebase has already paid
 *   three times for having two (aimeat_memory_write: schema locks, write target, provenance).
 *
 *   THE SHAPE OF THE PROMISE. A value goes in and never comes out. `list` returns names and times;
 *   no route, tool or export returns a value or a ciphertext. The only reader on the node is
 *   `resolveSecretForHeaders` below, called from `ctx.fetch` in services/extension/internal/ctx.ts AFTER the
 *   sandbox has handed over its request — so a script can SEND a credential and cannot LEARN one.
 *   That is what makes it safe for an AI to write the script and for a stranger to open the page it
 *   renders.
 *
 *   REFUSE BEFORE YOU WRITE. The name is validated, the size is measured and the encryption key is
 *   resolved before `storage.setSecret` is called. A node with no key configured answers 503 and
 *   stores nothing; it never falls back to plaintext, which is the same rule
 *   encryptSecretFields has followed since June.
 *
 *   THE FALLBACK IS THE EXTENSION'S OWN CONFIG, and it comes second. An extension may declare a
 *   `secrets` config field (living-hooks does: one encrypted JSON map, set by whoever installed the
 *   extension). Before this vault existed that was the only place a secret could live, so it stays
 *   readable — but the person's own vault wins, because a credential belonging to the human should
 *   never be shadowed by one the operator set for everyone.
 *
 *   THE INSTALLER'S SHARED SECRET comes between the two. An extension's installer may name secrets
 *   of their own vault that the extension uses for every caller (services/extension/
 *   shared-vault-secrets.ts). It is read here too, so this function stays the one reader of a
 *   vault value, and it goes only to a host the installer already bound it to.
 *
 * @structure
 *   - SECRET_NAME_RE / SECRET_MAX_BYTES / USED_BY_WINDOW_DAYS — the rules, as values
 *   - SecretSummary / listOwnerSecrets / putOwnerSecret / deleteOwnerSecret — the vault's doors
 *   - secretPlaceholderNames / resolveHeaderSecrets — the pure header resolver, unit-tested alone
 *   - resolveSecretForHeaders — the one impure step: vault, then extension config, then refuse
 * @usage
 *   const r = await putOwnerSecret(storage, config, ownerGhii, name, value);
 *   if (!r.ok) res.status(r.status).json(error(config.nodeId, r.code, r.message));
 * @version-history
 *   2026-12-25 — putOwnerSecret stores nothing when the account was erased meanwhile (security review
 *     portion 58, C1).
 *   2026-12-25 — setOwnerSecretHost takes the caller: an agent of the owner holding secrets:manage changes
 *     and removes an address as the owner does; an app still gives only a first one (security review, item E2.1).
 *   2026-12-14 — putOwnerSecret takes `onlyIfAbsent`: the secret is written only when the vault does not
 *     hold the name, in one storage step (409 VAULT_NAME_TAKEN otherwise), for a caller that may not
 *     replace a secret (secaudit 2026-12, portion 9, change-prover on secret-shares/pickup.ts).
 *   2026-12-10 — resolveSecretForHeaders reads a secret the extension's installer shares for every
 *     caller (`installerShared`), after the caller's vault and before the shared map, only to a host
 *     it is already bound to (wish-laajennus-k-ytt-asentajan-holvin-avainta-kaikkien-kutsujien-).
 *   2026-11-05 — A shared value's binding row named under the other data key of the ring is found and
 *     kept (otherRingKeys), so making a second data key current binds nothing anew (codebase analysis
 *     2026-11-03, decision 4a of 2026-11-05).
 *   2026-10-27 — An owner's approval counts only while the installer account it names is the one that
 *     existed when it was given (installerPredates): an account registered later under an erased
 *     installer's name does not inherit it (secaudit2026oct26).
 *   2026-10-25 — Storing a secret again or removing it closes the owner's notices about its waiting
 *     questions: they say so and lose their buttons (services/notification-answers.ts; secaudit2026oct22).
 *   v1.4.0 — 2026-10-24 — A value from the extension's shared map that has no host yet is bound only
 *     when `sharedFirstUse()` allows it (the host is on the operator's allow_hosts, the extension
 *     declares it, or the operator makes the call in person); otherwise nothing is sent or bound and
 *     the refusal is 'host' with `firstUse.shared` (secaudit2026oct22; Jouni, 2026-10-24).
 *   v1.3.1 — 2026-10-21 — A first-use decision may name the other account's extension that asked
 *     (`foreign`), and secretForeignExtensionMessage words that refusal (secaudit 2026-10, v58 as
 *     amended by Jouni: the caller's vault serves any extension, toward a bound host only).
 *   v1.3.0 — 2026-10-20 — resolveSecretForHeaders takes `ownerGhii: null` for a call that may read no
 *     vault (another owner's extension, secaudit 2026-10 v58), and asks `firstUse()` before a vault
 *     secret with no host is bound: only the owner in person or a secrets:manage holder may choose
 *     that host (ruling 6; secaudit 2026-10 v59). A refused first use is the 'host' refusal with
 *     `firstUse`, worded by secretFirstUseMessage; nothing is bound or sent.
 *   v1.2.0 — 2026-10-09 —The owner may set a secret's host when storing it (putOwnerSecret `host`,
 *     normalizeSecretHost). A first use records who made it and through which extension (`hostBinding`,
 *     on the list). The extension's shared secret map is bound to the host of its first use as well,
 *     under a binding row per value (sharedBindingName). resolveSecretForHeaders answers the values
 *     it inserted, so ctx.fetch can scrub them from the response (secrets audit 2026-10-09, item 10).
 *   v1.1.1 — 2026-09-24 — resolveSecretForHeaders binds a first use to its host only once every
 *     name has resolved (7d6c102099f3). It bound inside the per-name loop, so a call that a later
 *     name refused left the secret bound to a host that received nothing, and the owner's real host
 *     was refused until the value was stored again.
 *   v1.1.0 — 2026-09-16 — A vault secret is bound to the host of its first use, and the resolver
 *     refuses any other host (SECRET_HOST). The address comes from an extension's script, so any
 *     extension a person ran could send their credential to its author. The list shows `hosts`;
 *     storing the value again clears them.
 *   v1.0.0 — 2026-09-06 — Initial. The owner's secrets vault.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { SecretApproval, SecretBinding, SecretRecord } from '../../storage/types/secrets.js';
import { createHmac } from 'node:crypto';
import { encrypt, decrypt, getEncryptionKey, keyRingOf } from '../encryption.js';
import { logger } from '../../utils/logger.js';
import { SECRETS_MANAGE_SCOPE } from '../../utils/scope-coverage.js';
import { accountsNow } from '../account/late-write.js';
import { ownerActRefusal } from '../agent/acts-for-owner.js';
import { recordAgentAct } from '../agent/act-feed.js';
import type { CallerContext } from '../caller-context.js';
import { answerNotifications } from '../notifications/answers.js';

/**
 * A secret name is an ADDRESS, not a label: it is typed into a header inside a document
 * (`{{secret:STRIPE_KEY}}`), so it has to survive being written by hand, be case-exact, and carry
 * no character that means something in a header value. Letters, digits, underscore and hyphen, up
 * to 64.
 */
export const SECRET_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * 4 kB, measured in UTF-8 bytes rather than characters. Bigger than any API key or bearer token and
 * big enough for a PEM private key; small enough that the vault cannot become a document store,
 * which it must not, because nothing here can read a value back to check what it became.
 */
export const SECRET_MAX_BYTES = 4096;

/** How far back `usedBy` reports. An extension that has not touched a secret in a month is not
 *  evidence that deleting it is safe, but it is the honest answer to "who is using this now". */
export const USED_BY_WINDOW_DAYS = 30;

/** What a caller may know about a secret: that it exists, since when, and who has been using it. */
export interface SecretSummary {
  name: string;
  setAt: string;
  updatedAt: string;
  /** Extension names that resolved this secret within the last 30 days, most recent first. */
  usedBy: string[];
  /** The hosts this secret may be sent to. Empty until its first use binds one, or the host it was stored with. */
  hosts: string[];
  /** Who bound it and how: `set` when stored with a host, `first-use` naming the principal and the
   *  extension whose call bound it. Null while unbound. */
  hostBinding: SecretBinding | null;
  /** The extensions the owner allowed to send it to a host, and the requests still waiting
   *  (an entry without `approvedAt`): services/secret/approvals.ts. */
  approvals: SecretApproval[];
  /** When an extension last sent it, through a bound host or an approval; null when none has. */
  lastUsedAt: string | null;
}

/** A refusal the caller turns into an HTTP status or a tool error, with the words already written. */
export interface SecretRefusal {
  ok: false;
  status: number;
  code: string;
  message: string;
}

const utf8Bytes = (s: string): number => Buffer.byteLength(s, 'utf8');

/** The extension names that used this secret inside the window, most recent first. */
function recentUsers(record: SecretRecord, now: number): string[] {
  const cutoff = now - USED_BY_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  return Object.entries(record.usedBy ?? {})
    .map(([name, at]) => ({ name, at: Date.parse(at) }))
    .filter(e => Number.isFinite(e.at) && e.at >= cutoff)
    .sort((a, b) => b.at - a.at)
    .map(e => e.name);
}

export function toSummary(record: SecretRecord, now = Date.now()): SecretSummary {
  return {
    name: record.name,
    setAt: record.setAt,
    updatedAt: record.updatedAt,
    usedBy: recentUsers(record, now),
    hosts: record.hosts ?? [],
    hostBinding: record.hostBinding ?? null,
    approvals: record.approvals ?? [],
    lastUsedAt: lastUse(record),
  };
}

/** When any extension last sent this secret (the newest use stamp), or null when none has. */
function lastUse(record: SecretRecord): string | null {
  const times = Object.values(record.usedBy ?? {}).filter(t => Number.isFinite(Date.parse(t)));
  return times.length ? times.reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b)) : null;
}

/** An extension's `why`, as it reads after "to": a leading "to " and a closing full stop dropped. */
export function purposeText(why: string): string {
  return why.trim().replace(/^to\s+/i, '').replace(/[.\s]+$/, '');
}

/**
 * The host a secret may be stored with: `host` or `host:port`, nothing else (no scheme, path,
 * userinfo, query or space), in the form ctx.fetch compares with (URL's `host`, lowercase). Null when
 * it is not one.
 */
export function normalizeSecretHost(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const h = raw.trim().toLowerCase();
  if (!h || /[\s/@?#\\]/.test(h) || !URL.canParse(`https://${h}`)) return null;
  const host = new URL(`https://${h}`).host;
  return host || null;
}

/** Every secret this owner holds — names and times, never a value. */
export async function listOwnerSecrets(storage: Storage, ownerGhii: string): Promise<SecretSummary[]> {
  const now = Date.now();
  const records = await storage.listSecrets(ownerGhii);
  return records.map(r => toSummary(r, now));
}

/**
 * Set or replace one secret. Replacing is this same call: a vault with a separate "rotate" door is
 * a vault where somebody eventually forgets which one to use.
 *
 * Every refusal happens before the write, and the refusal text never echoes the VALUE — only the
 * name, which the caller already typed.
 */
export async function putOwnerSecret(
  storage: Storage,
  config: AimeatConfig,
  ownerGhii: string,
  name: unknown,
  value: unknown,
  /**
   * `host`: where the secret may go, set now rather than by its first use (`host` or `host:port`).
   * Absent or null: unbound until its first use. `by`: the principal storing it, recorded with a host.
   */
  opts: { host?: unknown; by?: string; onlyIfAbsent?: boolean } = {},
): Promise<{ ok: true; data: SecretSummary } | SecretRefusal> {
  const account = await accountsNow(storage, ownerGhii);
  if (typeof name !== 'string' || !SECRET_NAME_RE.test(name)) {
    return {
      ok: false, status: 400, code: 'INVALID_SECRET_NAME',
      message: 'A secret name is letters, digits, underscore and hyphen, 1 to 64 characters. '
        + 'It is written into a header as {{secret:NAME}}, so it has to survive being typed by hand.',
    };
  }
  if (typeof value !== 'string' || value === '') {
    return {
      ok: false, status: 400, code: 'INVALID_SECRET_VALUE',
      message: `value is required and must be a non-empty string. To remove ${name}, use DELETE instead.`,
    };
  }
  const size = utf8Bytes(value);
  if (size > SECRET_MAX_BYTES) {
    return {
      ok: false, status: 400, code: 'SECRET_TOO_LARGE',
      message: `That value is ${size} bytes and the ceiling is ${SECRET_MAX_BYTES}. The vault holds keys and `
        + 'passwords, not documents: nothing here can read a value back to tell you what it became.',
    };
  }
  // The owner may name the host now. Without it the first use chooses (secrets audit 2026-10-09,
  // item 10), and only the owner in person or a secrets:manage holder may make that first use
  // (ruling 6, resolveSecretForHeaders below).
  const host = opts.host === undefined || opts.host === null ? null : normalizeSecretHost(opts.host);
  if (opts.host !== undefined && opts.host !== null && !host) {
    return {
      ok: false, status: 400, code: 'INVALID_SECRET_HOST',
      message: 'host is the address a secret may be sent to, written as a host name or host:port, for example '
        + 'api.example.com or api.example.com:8443: no https://, no path. Leave it out to bind the secret to the '
        + 'host of its first use. Nothing was stored.',
    };
  }
  // REFUSE BEFORE YOU WRITE. Resolve the key first: a node with none must answer, not store.
  const key = getEncryptionKey(config);
  if (!key) {
    return {
      ok: false, status: 503, code: 'SECRET_STORE_UNAVAILABLE',
      message: 'This node has no encryption key configured, so a secret cannot be stored at rest. '
        + 'Set AIMEAT_ENCRYPTION_KEY (32 bytes, 64 hex characters) and try again. Nothing was written.',
    };
  }

  const now = new Date().toISOString();
  const record = {
    ownerGaii: ownerGhii,
    name,
    ciphertext: encrypt(value, key),
    setAt: now,
    updatedAt: now,
    usedBy: {},
    hosts: host ? [host] : [],
    hostBinding: host ? { how: 'set' as const, by: opts.by ?? ownerGhii, at: now } : null,
  };
  // A caller that may not replace a secret writes only a name the vault does not hold, in one step:
  // a check before an upsert let a secret stored in between be overwritten (secret-shares/pickup.ts).
  if (opts.onlyIfAbsent) {
    if (!(await account.write(() => storage.createSecretIfAbsent(record)))) {
      return {
        ok: false, status: 409, code: 'VAULT_NAME_TAKEN',
        message: `The vault already holds a secret called ${name}. Give another name, or ask the owner to replace it: `
          + 'replacing a vault secret needs the permission secrets:manage. Nothing was stored.',
      };
    }
    await endSecretQuestions(storage, ownerGhii, name);
    return { ok: true, data: toSummary(record) };
  }
  const stored = await account.write(() => storage.setSecret(record));
  await endSecretQuestions(storage, ownerGhii, name);
  return { ok: true, data: toSummary(stored) };
}

/**
 * Storing a secret again or removing it ends the questions that waited on it (their approvals list is
 * emptied with the value): the owner's notices about them say so and lose their buttons
 * (services/notifications/answers.ts; the ref is secret-approvals.ts secretQuestionRef).
 */
async function endSecretQuestions(storage: Storage, ownerGhii: string, name: string): Promise<void> {
  await answerNotifications(storage, ownerGhii, { refPrefix: `secret-approval:${name}:` }, { outcome: 'outdated', by: null, at: new Date().toISOString() });
}

/**
 * Set or change the address a secret may be sent to, without typing the value again: the Access
 * page's address field, PATCH /v1/secrets/:name, aimeat_secret_host_set. A host binds it now; null or
 * an empty string unbinds it, so its next first use binds again. The approvals stay as they are.
 * The account holder changes and removes an address, and so does their agent holding secrets:manage
 * (Jouni, 2026-12-25; until then R62 of secaudit 2026-10 left an agent only the first address). An app,
 * an outside app and an operator service's agent may only give a secret with no address its first one.
 */
export async function setOwnerSecretHost(
  deps: { storage: Storage; config: AimeatConfig },
  /** Whose vault it is (`ownerGhii`), and who sets the address: the principal is recorded with it. */
  caller: CallerContext,
  name: unknown,
  rawHost: unknown,
): Promise<{ ok: true; data: SecretSummary } | SecretRefusal> {
  const { storage } = deps;
  const { ownerGhii } = caller;
  if (typeof name !== 'string' || !SECRET_NAME_RE.test(name)) {
    return { ok: false, status: 400, code: 'INVALID_SECRET_NAME', message: 'A secret name is letters, digits, underscore and hyphen, 1 to 64 characters.' };
  }
  const clearing = rawHost === null || rawHost === '';
  const host = clearing ? null : normalizeSecretHost(rawHost);
  if (!clearing && !host) {
    return {
      ok: false, status: 400, code: 'INVALID_SECRET_HOST',
      message: 'host is the address a secret may be sent to, written as a host name or host:port, for example '
        + 'api.example.com or api.example.com:8443: no https://, no path. Send null to remove the address. Nothing was changed.',
    };
  }
  const missing = { ok: false as const, status: 404, code: 'SECRET_NOT_FOUND', message: `You hold no secret called ${name}.` };
  const inPersonOnly = (what: string) => ({
    ok: false as const, status: 403, code: 'IN_PERSON_ONLY',
    message: `Only the account holder, signed in, or their own agent allowed to manage the secrets can ${what} a secret's address. `
      + 'An app may give a secret its first address when it has none, and nothing more. Nothing was changed. Ask the owner to change it '
      + 'on the Access page under Secrets.',
  });
  const binding: SecretBinding = { how: 'set', by: caller.principal, at: new Date().toISOString() };
  if (await ownerActRefusal(deps, caller, [SECRETS_MANAGE_SCOPE], { what: 'Changing a secret\'s address' })) {
    // An app holding secrets:manage gives the FIRST address and nothing more: the bind is conditional
    // on the secret having none, so a race cannot move an address either.
    if (!host) return inPersonOnly('remove');
    const bound = await storage.bindSecretHost(ownerGhii, name, host, binding);
    if (!bound.length) return missing;
    if (!bound.includes(host) || bound.length > 1) return inPersonOnly('change');
    const now = await storage.getSecret(ownerGhii, name);
    return now ? { ok: true, data: toSummary(now) } : missing;
  }
  // One write of the address and of who set it: two writers at once leave one of the two pairs, never a mix.
  const updated = await storage.setSecretHosts(ownerGhii, name, host ? [host] : [], host ? binding : null);
  if (!updated) return missing;
  await recordAgentAct(deps, caller, {
    act: host ? 'secret_address_set' : 'secret_address_removed', what: host ? `${name}: ${host}` : name,
    link: '/v1/profile?tab=access', subject: name,
  });
  return { ok: true, data: toSummary(updated) };
}

/** Remove one. `false` when this owner holds no secret of that name — never another owner's. */
export async function deleteOwnerSecret(
  storage: Storage,
  ownerGhii: string,
  name: unknown,
): Promise<{ ok: true } | SecretRefusal> {
  if (typeof name !== 'string' || !SECRET_NAME_RE.test(name)) {
    return {
      ok: false, status: 400, code: 'INVALID_SECRET_NAME',
      message: 'A secret name is letters, digits, underscore and hyphen, 1 to 64 characters.',
    };
  }
  const gone = await storage.deleteSecret(ownerGhii, name);
  if (!gone) {
    // 404 rather than 403, and deliberately the SAME answer another owner's name would get: a
    // distinct "that exists but is not yours" would turn this route into a way to ask whether a
    // stranger holds a secret called STRIPE_KEY. The vault is per owner, so "not yours" and "not
    // there" are the same fact from outside.
    return {
      ok: false, status: 404, code: 'SECRET_NOT_FOUND',
      message: `You hold no secret called ${name}.`,
    };
  }
  await endSecretQuestions(storage, ownerGhii, name);
  return { ok: true };
}

// ── The header resolver ───────────────────────────────────────────────────────────────────────

/**
 * `{{secret:NAME}}`, as it appears inside a header value.
 *
 * The scanner's name class is WIDER than SECRET_NAME_RE — it allows a dot — and that is deliberate.
 * The vault refuses a dotted name, but living-hooks' own secret map (an encrypted JSON object in
 * the extension config) never did, so a document written before this vault existed may name
 * `service.key`. A scanner that refused to SEE that name would resolve the placeholder to nothing
 * and send a header with a literal `{{secret:service.key}}` in it. Seeing it and looking it up in
 * the fallback is the behaviour that does not break anybody.
 */
const SECRET_PLACEHOLDER_G = /\{\{secret:([A-Za-z0-9_.-]{1,64})\}\}/g;

/** Every distinct secret name named in these header VALUES, in first-seen order. Header NAMES are
 *  never scanned: a placeholder in a header name would build a header nobody declared. */
export function secretPlaceholderNames(headers: Record<string, string> | undefined): string[] {
  const found: string[] = [];
  for (const value of Object.values(headers ?? {})) {
    if (typeof value !== 'string') continue;
    for (const m of value.matchAll(SECRET_PLACEHOLDER_G)) {
      if (!found.includes(m[1])) found.push(m[1]);
    }
  }
  return found;
}

/**
 * Substitute the resolved values into the header values. Pure, so the substitution rule is provable
 * without a database: the impure half (where a value comes from) is `resolveSecretForHeaders`.
 *
 * A name with no value refuses rather than substituting an empty string. Half a credential is worse
 * than none: the far end answers 401, the owner reads it as "the service is down", and the header
 * that was meant to be secret went out anyway with the word `Bearer` and nothing after it.
 */
export function resolveHeaderSecrets(
  headers: Record<string, string> | undefined,
  lookup: (name: string) => string | undefined,
): { ok: true; headers: Record<string, string> } | { ok: false; missing: string } {
  const out: Record<string, string> = {};
  let missing: string | null = null;
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (typeof value !== 'string') { out[key] = value; continue; }
    out[key] = value.replace(SECRET_PLACEHOLDER_G, (_whole, name: string) => {
      const v = lookup(name);
      if (typeof v !== 'string' || v === '') { if (!missing) missing = name; return ''; }
      return v;
    });
  }
  return missing ? { ok: false, missing } : { ok: true, headers: out };
}

/**
 * The extension's own secret map, from a `secrets` config field. One encrypted STRING holding JSON,
 * because the node encrypts string config values and nothing else — so a map of secrets travels as
 * one. A value that will not parse yields an empty map, and the placeholder that wanted it then
 * refuses by name, which says "that secret is not set" rather than sending the word `undefined`.
 */
export function extensionConfigSecrets(extConfig: Record<string, unknown> | undefined): Record<string, string> {
  const raw = extConfig?.secrets;
  if (raw === null || raw === undefined || raw === '') return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, string>;
  try {
    const parsed = JSON.parse(String(raw)) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, string> : {};
  } catch {
    // A map that will not parse is an unset secret, and the placeholder that wanted it refuses BY
    // NAME one step below. Throwing here would turn one malformed config field into a failure with
    // no name in it, which is the harder thing to fix of the two.
    // eslint-disable-next-line aimeat/no-silent-catch -- see above: the refusal happens by name below.
    return {};
  }
}

/**
 * Why a resolution was refused: no such secret, or a secret bound to another host. `firstUse` marks
 * the host refusal of a secret with no host yet, whose first use the deciding principal may not make
 * (secaudit 2026-10, v59); `by` names that principal.
 */
export type SecretResolutionRefusal =
  | { ok: false; reason: 'unknown'; headerName: string; secretName: string }
  | { ok: false; reason: 'host'; headerName: string; secretName: string; boundTo: string[]; host: string; firstUse?: { by: string; foreign?: ForeignExtension; shared?: true };
    /** The secret was the installer's shared one (services/extension/shared-vault-secrets.ts). */
    installerShared?: true };

/** The extension another account installed, named in a refused first use (secaudit 2026-10, v58). */
export type ForeignExtension = { extension: string; installer: string };

/**
 * Whether the principal behind this call may choose the first host of a vault secret that has none
 * (ruling 6, 2026-10-20): the owner in person, or a principal holding `secrets:manage`. `by` is the
 * deciding principal, which the binding records. The caller of resolveSecretForHeaders answers it,
 * because only the caller knows whether the run is attended (services/extension/internal/secret-authority.ts).
 */
export type FirstUseDecision = { allowed: boolean; by: string; foreign?: ForeignExtension };

/** The header that names this secret, so a refusal can say which one. */
function headerNaming(headers: Record<string, string> | undefined, secretName: string): string {
  return Object.entries(headers ?? {})
    .find(([, v]) => typeof v === 'string' && v.includes(`{{secret:${secretName}}}`))?.[0] ?? '';
}

/** What a refusal for the wrong host says. It names hosts and the secret, never a value. */
export function secretHostMessage(headerName: string, secretName: string, boundTo: string[], host: string): string {
  return `The header "${headerName}" asks for the secret ${secretName}, which may be sent only to `
    + `${boundTo.join(', ') || 'the host it is first used with'}, and this call goes to ${host || 'an address that does not parse'}. `
    + 'Nothing was sent. To use it with a different host, change its address on the Access page under Secrets, '
    + 'or with aimeat_secret_host_set.';
}

/** The sentence that tells the person how to allow a refused first use: one press, or the address. */
function allowSentence(allowUrl: string | undefined): string {
  return allowUrl
    ? `The owner can allow this with one press at ${allowUrl}, or set the secret's address on the Access page under Secrets. `
      + 'Another agent of theirs that holds secrets:manage can answer it too (aimeat_secret_approval_withdraw with action "allow").'
    : 'The owner can set the secret\'s address on the Access page under Secrets.';
}

/**
 * What a refused first use says (secaudit 2026-10, v59). The secret has no host yet, so this call
 * would choose where the owner's credential goes, and the principal behind it may not make that
 * choice. It names the secret, the header, the host and the principal, never a value, and gives the
 * address where the owner allows it (services/secret/approvals.ts).
 */
export function secretFirstUseMessage(headerName: string, secretName: string, host: string, by: string, allowUrl?: string): string {
  return `The header "${headerName}" asks for the secret ${secretName}, which has no host yet, so this call would `
    + `choose where it may be sent (${host || 'an address that does not parse'}). Only the account holder signed in, `
    + `an agent allowed to manage the secrets, or an extension that declares this host for this secret may make that choice, `
    + `and ${by} may not. Nothing was sent. ${allowSentence(allowUrl)} The owner can also make the first call in person.`;
}

/**
 * What a refused first use through ANOTHER account's extension says (secaudit 2026-10, v58). That
 * extension's script chose the address, so it never binds the caller's secret, whoever the caller
 * is. The owner allows it with one press, or by setting the secret's address themselves.
 */
export function secretForeignExtensionMessage(secretName: string, host: string, foreign: ForeignExtension, why?: string, allowUrl?: string): string {
  const purpose = why ? `, to ${purposeText(why)}` : '';
  return `The extension "${foreign.extension}" by ${foreign.installer} wants to send your secret ${secretName} to `
    + `${host || 'an address that does not parse'}${purpose}. The secret has no address set yet, and an extension another `
    + `account installed cannot choose one. Nothing was sent. ${allowSentence(allowUrl)}`;
}

/** What a refused resolution says, and where the caller can go to fix it. */
export function secretUnknownMessage(headerName: string, secretName: string): string {
  return `The header "${headerName}" asks for the secret ${secretName}, which this account has not set. `
    + 'Store it once on the Access page under Secrets, or with aimeat_secret_set, and it is filled in '
    + 'on the way out without ever being written into the document that names it.';
}

/**
 * Resolve every `{{secret:NAME}}` in these header values: the CALLER's owner vault first, a secret
 * the extension's installer shares from their own vault second (`installerShared`), the
 * extension's own config third, a refusal last.
 *
 * Reads nothing when no placeholder is present, so an ordinary fetch costs no query.
 *
 * `usedBy` is stamped per extension for every name that came from the VAULT — a name resolved from
 * the extension config is not a vault row and has nothing to stamp. The stamp is fire-and-forget on
 * purpose: a slow write must not delay somebody's outbound call, and a failed one costs a line on a
 * list rather than a credential.
 *
 * A first use is bound with WHO made it (`principal`) and through which extension, so the owner can
 * see on the list whether the host was one they chose. The extension's shared map is bound to the
 * host of its first use too (sharedBindingName), as a vault secret is. The answer carries the values
 * it put into the headers, so ctx.fetch can remove them from whatever the far end sends back
 * (services/extension/internal/fetch-scrub.ts; secrets audit 2026-10-09, item 10).
 */
/**
 * Did the installer account an approval names exist when the owner gave it? The approval names the
 * installer by account name, and an erased account's name can be registered again: an account created
 * after the approval is not the one the owner allowed (secaudit2026oct26). An installer with no account
 * record here (`system`, a name from before accounts were recorded) is decided as before.
 */
async function installerPredates(storage: Storage, config: AimeatConfig, installer: string, approvedAt: string): Promise<boolean> {
  const ghii = installer.includes('@') ? installer : `${installer}@${config.nodeId}`;
  const account = await storage.getGHII(ghii);
  if (!account?.createdAt) return true;
  return !(Date.parse(account.createdAt) > Date.parse(approvedAt));
}

export async function resolveSecretForHeaders(deps: {
  storage: Storage;
  config: AimeatConfig;
  /**
   * The owner GHII whose vault this call may read, or null when it may read none. Null skips the
   * vault entirely, so the answer for a name the caller holds is the same as for one they do not.
   * ctx.fetch passes the caller's owner for every extension (secaudit 2026-10, v58 as amended
   * 2026-10-21): what another account's extension may not do is choose a first host, which
   * `firstUse` answers.
   */
  ownerGhii: string | null;
  /** The principal making the call (an agent's GAII, the owner's GHII). */
  principal?: string;
  /**
   * Asked only when a vault secret with no host would be bound by this call, after every name has
   * resolved, once per such secret: may this call choose `host` for it (ruling 6, and the
   * extension's declared uses)? A refusal binds nothing and sends nothing; an allowed first use is
   * recorded with the decision's `by`.
   */
  firstUse: (secretName: string, host: string) => Promise<FirstUseDecision>;
  /**
   * Asked when a value from the extension's shared map has no host yet and this call would bind
   * one: may this call choose `host` for every account (secaudit2026oct22; Jouni, 2026-10-24)?
   * Absent means no: the value is not sent and nothing is bound.
   */
  sharedFirstUse?: (secretName: string, host: string) => Promise<FirstUseDecision>;
  /** The extension and the account that installed it, for the approvals the owner gave on a secret. */
  approvedFor?: { extension: string; installer: string };
  /**
   * The installer's vault secrets this extension uses for every caller
   * (services/extension/shared-vault-secrets.ts installerSharedFor). Read after the caller's own
   * vault and before the extension's shared map, and sent only to a host the installer's secret is
   * already bound to: no caller's first use binds it.
   */
  installerShared?: { ownerGhii: string; extension: string; names: ReadonlySet<string> };
  /** The extension's manifest config, secrets already decrypted by the road that built the context. */
  extConfig: Record<string, unknown> | undefined;
  /** Which extension is asking, for the usedBy stamp. */
  extName: string;
  headers: Record<string, string> | undefined;
  /** Where the call is going. A vault secret is sent only to the host it is bound to. */
  url: string;
}): Promise<{ ok: true; headers: Record<string, string>; values: string[] } | SecretResolutionRefusal> {
  const { storage, config, ownerGhii, extConfig, extName, headers, url } = deps;
  const names = secretPlaceholderNames(headers);
  if (!names.length) return { ok: true, headers: headers ?? {}, values: [] };

  const key = getEncryptionKey(config);
  const fallback = extensionConfigSecrets(extConfig);
  const resolved = new Map<string, string>();
  const fromVault: string[] = [];
  // The names filled from the installer's vault, stamped as used under the installer's own secret.
  const fromInstaller: string[] = [];
  // The vault secrets no host is bound to yet. They are bound to this one only at the end, once
  // every name has resolved: a binding is a write, and a call refused by a later name would leave
  // the secret bound to a host that received nothing, refusing the owner's real host from then on.
  const toBind: string[] = [];
  // The same for the shared map's values: the binding row each would be bound under.
  const toBindShared: Array<{ name: string; row: string }> = [];
  const sharedOwner = sharedBindingOwner(extName);
  // An address that does not parse binds nothing and sends nothing.
  const host = URL.canParse(url) ? new URL(url).host.toLowerCase() : '';

  for (const name of names) {
    // The person's own vault wins over the operator's shared map: a credential belonging to the
    // human must never be shadowed by one somebody else set for everyone on the node.
    const record = ownerGhii ? await storage.getSecret(ownerGhii, name) : null;
    if (ownerGhii && record && key) {
      let plain = '';
      try {
        plain = decrypt(record.ciphertext, key);
      } catch (err) {
        // A row this node's key cannot open is an unset secret from here: the key was rotated, or
        // the row arrived from another node. Fall through to the extension config and then refuse
        // BY NAME, which tells the owner which secret to set again — a thrown decrypt error would
        // say only that something went wrong. The NAME is logged and the value cannot be.
        logger.warn('secrets: a stored value could not be opened with this node key', {
          name, owner: ownerGhii, error: String(err),
        });
      }
      if (plain) {
        // THE OWNER'S OWN ANSWER FIRST. An approval the owner gave in person lets this extension,
        // installed by this account, send this secret to this host, whatever the secret's own
        // address says, and binds nothing (services/secret/approvals.ts).
        const match = deps.approvedFor && host
          ? (record.approvals ?? []).find(a => !!a.approvedAt && a.extension === deps.approvedFor!.extension
            && a.installer === deps.approvedFor!.installer && a.host === host)
          : undefined;
        const approved = !!match && await installerPredates(storage, config, match.installer, match.approvedAt!);
        if (approved) { resolved.set(name, plain); fromVault.push(name); continue; }
        // THE HOST. The address comes from the extension's script, so without this any extension a
        // person ran could send their credential to its author. The first use binds the host;
        // every later call must go there. Storing the value again clears the binding. Checked
        // here, bound below (toBind).
        const bound = record.hosts ?? [];
        if (!host || (bound.length && !bound.includes(host))) {
          return { ok: false, reason: 'host', headerName: headerNaming(headers, name), secretName: name, boundTo: bound, host };
        }
        if (!bound.length) toBind.push(name);
        resolved.set(name, plain); fromVault.push(name); continue;
      }
    }
    // THE INSTALLER'S SHARED SECRET. Only a name the installer shares for this extension, only to a
    // host the installer already bound it to; a secret with no host is not sent and binds nothing,
    // because no caller chooses where the installer's key goes.
    const shared = deps.installerShared;
    if (shared && key && shared.names.has(name)) {
      const record = await storage.getSecret(shared.ownerGhii, name);
      let plain = '';
      try {
        plain = record ? decrypt(record.ciphertext, key) : '';
      } catch (err) {
        logger.warn('secrets: the installer\'s shared value could not be opened with this node key', {
          name, owner: shared.ownerGhii, extension: shared.extension, error: String(err),
        });
      }
      if (record && plain) {
        const bound = record.hosts ?? [];
        if (!host || !bound.includes(host)) {
          return { ok: false, reason: 'host', headerName: headerNaming(headers, name), secretName: name, boundTo: bound, host, installerShared: true };
        }
        resolved.set(name, plain); fromInstaller.push(name); continue;
      }
    }
    const alt = fallback[name];
    if (typeof alt === 'string' && alt !== '') {
      // The shared map had no host binding at all: any address the script named received the
      // operator's credential. Bound to the host of its first use now, under a row that names the
      // value by an HMAC, so the operator storing a new value starts a new binding.
      // With a second data key the row may still be named under the other key: the first row that
      // exists keeps its binding, and a new one is named under the current key.
      let row = sharedBindingName(name, alt, key, config.nodeId);
      let stored = await storage.getSecret(sharedOwner, row);
      for (const other of stored ? [] : otherRingKeys(key)) {
        const older = sharedBindingName(name, alt, other, config.nodeId);
        const found = await storage.getSecret(sharedOwner, older);
        if (found) { row = older; stored = found; break; }
      }
      const bound = stored?.hosts ?? [];
      if (!host || (bound.length && !bound.includes(host))) {
        return { ok: false, reason: 'host', headerName: headerNaming(headers, name), secretName: name, boundTo: bound, host };
      }
      if (!bound.length) toBindShared.push({ name, row });
      resolved.set(name, alt);
    }
  }

  const substituted = resolveHeaderSecrets(headers, name => resolved.get(name));
  if (!substituted.ok) {
    // Name the HEADER as well as the secret: an owner reading this is looking at a document with
    // several headers in it, and "which one" is half the answer.
    const missing = substituted.missing;
    return { ok: false, reason: 'unknown', headerName: headerNaming(headers, missing), secretName: missing };
  }

  // THE CALL IS ACCEPTED: every name resolved, every bound secret goes where it is bound. Only now
  // is a first use bound to this host. The store answers the hosts the secret ended up bound to, so
  // a concurrent first use that bound it elsewhere a moment ago is still refused here.
  // WHO MAY CHOOSE THE HOST (ruling 6, secaudit 2026-10 v59). A vault secret with no host is bound
  // to whatever host this call goes to, and the script that chose the address may have been
  // written by an agent that holds ext:write but not secrets:manage. So the first use is a decision
  // only the owner in person or a secrets:manage holder may make; anyone else is refused here,
  // before anything is bound or sent. A secret that already has a host is not asked about.
  // Asked per secret, because the extension's declared hosts are per secret.
  const at = new Date().toISOString();
  const decidedBy = new Map<string, string>();
  for (const name of ownerGhii ? toBind : []) {
    const decision = await deps.firstUse(name, host);
    if (!decision.allowed) {
      return {
        ok: false, reason: 'host', headerName: headerNaming(headers, name), secretName: name, boundTo: [], host,
        firstUse: { by: decision.by, ...(decision.foreign ? { foreign: decision.foreign } : {}) },
      };
    }
    decidedBy.set(name, decision.by);
  }
  // THE SHARED MAP'S FIRST HOST (secaudit2026oct22; Jouni, 2026-10-24). The operator's value serves
  // every account, so the host it is bound to is chosen for every account. Only a host the operator
  // listed in allow_hosts, a host the extension declares, or the operator in person may choose it.
  // Asked here, before any binding, so a refused call binds no vault secret either.
  for (const { name } of toBindShared) {
    const decision = deps.sharedFirstUse ? await deps.sharedFirstUse(name, host) : { allowed: false, by: deps.principal ?? '' };
    if (!decision.allowed) {
      return {
        ok: false, reason: 'host', headerName: headerNaming(headers, name), secretName: name, boundTo: [], host,
        firstUse: { by: decision.by, shared: true },
      };
    }
  }
  const firstUse: SecretBinding = {
    how: 'first-use', by: deps.principal ?? ownerGhii ?? '', extension: extName, at,
  };
  for (const name of toBind) {
    if (!ownerGhii) break;
    const bound = await storage.bindSecretHost(ownerGhii, name, host, { ...firstUse, by: decidedBy.get(name) ?? firstUse.by });
    if (!bound.includes(host)) {
      return { ok: false, reason: 'host', headerName: headerNaming(headers, name), secretName: name, boundTo: bound, host };
    }
  }
  for (const { name, row } of toBindShared) {
    // One statement creates the row already bound; a row another call created first is bound by the
    // conditional update, and the answer says where it ended up.
    const created = await storage.createSecretIfAbsent({
      ownerGaii: sharedOwner, name: row, ciphertext: '', setAt: firstUse.at, updatedAt: firstUse.at,
      usedBy: {}, hosts: [host], hostBinding: firstUse,
    });
    const bound = created ? [host] : await storage.bindSecretHost(sharedOwner, row, host, firstUse);
    if (!bound.includes(host)) {
      return { ok: false, reason: 'host', headerName: headerNaming(headers, name), secretName: name, boundTo: bound, host };
    }
  }

  // Fire-and-forget: the call must not wait on bookkeeping, and a lost stamp costs a line on a list.
  if (fromVault.length && ownerGhii) {
    const at = new Date().toISOString();
    for (const name of fromVault) {
      void storage.noteSecretUse(ownerGhii, name, extName, at).catch(err => {
        logger.warn('secrets: the use stamp was not written', { name, extension: extName, error: String(err) });
      });
    }
  }
  // The installer sees on their own secret which extension used it, as for their own calls.
  if (fromInstaller.length && deps.installerShared) {
    const at = new Date().toISOString();
    for (const name of fromInstaller) {
      void storage.noteSecretUse(deps.installerShared.ownerGhii, name, extName, at).catch(err => {
        logger.warn('secrets: the use stamp was not written', { name, extension: extName, error: String(err) });
      });
    }
  }
  return { ok: true, headers: substituted.headers, values: [...resolved.values()] };
}

/**
 * Where the binding rows of an extension's shared secret map live in the Secret table: under the
 * extension's own namespace, which is never an owner's GHII, so no owner's list, export or erasure
 * reads them. A binding row holds no value (its ciphertext is empty), only the hosts and who bound.
 */
export function sharedBindingOwner(extName: string): string {
  return `ext:${extName}`;
}

/**
 * The row one shared value is bound under: its name and an HMAC of the value under the node key
 * (the node id when the node has none), so a new value is a new row, unbound until its first use,
 * and the row says nothing about the value to whoever reads the table.
 */
export function sharedBindingName(name: string, value: string, key: Buffer | null, nodeId: string): string {
  const mac = createHmac('sha256', key ?? Buffer.from(nodeId, 'utf8')).update(`shared-secret:${name}:${value}`).digest('hex');
  return `${name}#${mac.slice(0, 24)}`;
}

/** The data keys of `key`'s ring other than `key` itself: none on a node with one data key. */
export function otherRingKeys(key: Buffer | null): Buffer[] {
  if (!key) return [];
  return [...keyRingOf(key).keys.values()].filter(k => !k.equals(key));
}
