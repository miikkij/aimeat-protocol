/**
 * @file src/services/secret-shares/pickup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Picking a secret share up: decide who is asking (a named person, an organism member,
 *   their agent, or a code holder), decide what they may receive under the share's protection, count
 *   one pickup atomically, and hand over the content, or copy it into the picker's vault.
 *
 *   THE PROTECTION DECIDES WHAT AN AGENT RECEIVES (Jouni, 2026-11-14).
 *   - open: anyone allowed receives the content, agents included.
 *   - sealed: an agent never receives the content. It may put it into its owner's vault (to: vault),
 *     where it is used through {{secret:NAME}} and never read back. A person signed in, or a code
 *     holder, receives it. A code holder with no sign-in is whoever holds the code: the node cannot
 *     tell a person from a script there, and the maker chose that when they chose a code alone.
 *   - e2e: only a recipient's own registered device opens it. The node hands over the envelope and
 *     that person's wrapped keys (or the code salt), and refuses every agent and every vault copy.
 *
 *   EVERY CHECK BEFORE THE COUNT. The vault name, size and address are checked, and the code
 *   compared, before claimSecretSharePickup spends a pickup; a pickup is spent only on a call that
 *   then succeeds.
 *
 *   GUESSING A CODE DOES NOT PAY. Wrong codes are counted per share and per caller, 10 in 15
 *   minutes each. The caller is its network address, an IPv6 address counted as its /64 network as
 *   every rate limit of the node counts it (middleware/rate-limit.ts ipRateKey), and, for a signed-in
 *   call with no address (an MCP tool), its owner's account. Past the caller's 10 the answer is 429
 *   to that caller until the window ends. Past the share's 10 every check on the share waits before
 *   the comparison (utils/guess-delay.ts, 2 s at most) and the right code still opens it: the share's
 *   count slows guessing and never locks its recipient out. The share keeps at most
 *   WRONG_CODE_EVENTS refused-code events a year; the last one says that later wrong codes are not
 *   recorded.
 *
 *   A VAULT COPY FOLLOWS THE VAULT'S RULE. Writing the vault is secrets:manage (routes/secrets.ts).
 *   A caller without it (an agent holding only secrets:share) puts a share into its owner's vault
 *   under a name the vault does not hold yet, and binds it to no address, or only to the fixed host
 *   of the service the node checked the share for (check.ts recipeHost). Its first use then asks the
 *   owner where it may go (services/secret/vault.ts, ruling 6). The owner in person and a
 *   secrets:manage holder replace a secret and set its address as the vault route lets them.
 * @structure PickupResult · WRONG_CODE_EVENTS · verifyShareCode · pickupShare
 * @version-history
 *   2026-12-30 — Reads a long run of spaces or marks in one pass (utils/trim-end.ts; security review portion 98).
 *   2026-12-30 — The code of a personal share is refused while its maker's account is deactivated
 *     (internal/access.ts makerDeactivated; security review portion 98).
 *   2026-12-24 — A code sent through invoke counts to the caller's account, not to the node's own
 *     address (middleware/rate-limit.ts limitCallerOf; security review portion 53, F-b5e77c3180).
 *   2026-12-16 — The code is checked by utils/guess-delay.ts checkGuessedSecret, the one check every
 *     guessed secret asks; the counts, keys, limits and answers are the same (security review portion 22, Q2).
 *   v1.2.1 — 2026-12-14 — That vault copy is written only if the name is still free, in one storage
 *     step: a secret the owner stored between the check and the write was overwritten (change-prover).
 *   v1.2.0 — 2026-12-14 — A vault copy by a caller without secrets:manage takes a new name and no
 *     address of its own choosing (F-572d226cf9). Wrong codes are counted per IPv6 /64, and per
 *     account when the call has no address (F-0235b393a2). A share keeps at most 20 refused-code
 *     events a year (F-daf5484399). Security review M10.
 *   v1.1.0 — 2026-12-12 — The share's wrong-code count slows its checks instead of refusing them, so
 *     the right code is accepted whatever the count (unit review 2026-12-10, X-407c1294ba; decision of
 *     2026-12-11). The address's limit is unchanged.
 *   v1.0.0 — 2026-11-14 — Initial (wish-holvi-salaisuuksien-talletus-jako-ja-nouto-ihmisille-ja-agen).
 */
import type { SecretShareRecord } from '../../storage/types/secret-shares.js';
import type { CallerContext } from '../caller-context.js';
import { decrypt, getEncryptionKey } from '../encryption.js';
import { emitChange } from '../event-bus.js';
import { windowCounter } from '../ephemeral-claims.js';
import { checkGuessedSecret } from '../../utils/guess-delay.js';
import { ipRateKey, type LimitCaller } from '../../middleware/rate-limit.js';
import { SECRETS_MANAGE_SCOPE } from '../../utils/scope-coverage.js';
import { putOwnerSecret, SECRET_MAX_BYTES, type SecretSummary } from '../secret/vault.js';
import { normalizeSecretHost, SECRET_NAME_RE } from '../secret-record/names.js';
import { hmacMatches, normalizeCode, refuse, SHARE_ID_RE, type ShareRefusal } from './rules.js';
import { makerDeactivated, scopeRefusal, shareRolesOf } from './internal/access.js';
import { recipeHost } from './internal/check.js';
import { record } from './internal/events.js';
import { tellMaker } from './internal/notices.js';
import { shareView, publicCard, type ShareView, type ShareCard } from './internal/view.js';
import type { ShareDeps, ShareResult } from './rules.js';
import { trimOf } from '../../utils/trim-end.js';

const CODE_WINDOW_MS = 15 * 60 * 1000;
const CODE_TRIES = 10;
const CODE_KIND = 'secret-share-code';
/** The most refused-code events one share keeps in WRONG_CODE_EVENTS_WINDOW_MS. */
export const WRONG_CODE_EVENTS = 20;
const WRONG_CODE_EVENTS_WINDOW_MS = 366 * 24 * 60 * 60 * 1000;
const wrongCodeEvents = windowCounter('secret-share-code-events');

export interface PickupResult {
  share: ShareView | ShareCard;
  /** to: reveal under open or sealed. */
  content?: { format: string; text?: string; content_base64?: string; file_name: string | null; content_type: string | null };
  /** to: vault. */
  vault?: SecretSummary;
  /** e2e: what the recipient's browser opens. */
  envelope?: string;
  wrapped_keys?: Array<{ key_id: string; wrapped: string }>;
  code_salt?: string | null;
}

const notFound = (): ShareRefusal => refuse(404, 'NOT_FOUND', 'No such secret share, or it is not yours to pick up.');
const gone = (s: SecretShareRecord): ShareRefusal => refuse(410, 'NOT_AVAILABLE',
  s.status === 'revoked' ? 'Its maker withdrew this share.' : s.status === 'waiting' ? 'This request has not been filled yet.' : 'This share has ended: its pickups or its time ran out.');

/**
 * The one verifier of a pickup code: the route's credential strategy (auth/credential-strategies.ts
 * 'secret-share-code') and pickupShare both call it. Counts a wrong code per share and per caller:
 * the address as its rate-limit key (an IPv6 /64), or the owner's account when a signed-in call has
 * no address (an MCP tool, or a request the node sent to itself for a caller), so neither new
 * addresses of one network nor new agents of one account buy new tries. A route gives
 * limitCallerOf(req) as `from`; a string is an address.
 */
export async function verifyShareCode(
  deps: ShareDeps, id: string, offered: string, from: LimitCaller | string, caller: CallerContext | null,
): Promise<{ ok: true; share: SecretShareRecord } | ShareRefusal> {
  const { address, account } = typeof from === 'string' ? { address: from, account: null } : from;
  if (!SHARE_ID_RE.test(id) || !offered) return notFound();
  const share = await deps.storage.getSecretShare(id);
  const key = getEncryptionKey(deps.config);
  if (!share || !key || !share.recipients.code || !share.codeHash) return notFound();
  const holder = account ?? caller?.ownerGhii;
  const callerKey = address ? `addr:${ipRateKey(address)}` : holder ? `acct:${holder}` : null;
  // The share's own count slows every check on it and refuses none: someone who knows only the link
  // could otherwise keep its rightful recipient out with ten wrong codes a quarter (X-407c1294ba).
  // The caller's count refuses that caller (utils/guess-delay.ts checkGuessedSecret).
  const value = share.protectionLevel === 'e2e' ? offered.toLowerCase() : normalizeCode(offered);
  const outcome = await checkGuessedSecret({
    kind: CODE_KIND, windowMs: CODE_WINDOW_MS,
    item: { key: `share:${id}`, limit: CODE_TRIES },
    caller: callerKey ? { key: callerKey, limit: CODE_TRIES } : null,
  }, () => hmacMatches(key, 'code', id, value, share.codeHash!));
  if (outcome === 'too-many') return refuse(429, 'TOO_MANY_TRIES', 'Too many wrong codes. Wait 15 minutes and try again.');
  if (outcome === 'wrong') {
    // One row per wrong code up to WRONG_CODE_EVENTS a year; the last says later ones are not
    // recorded, so the maker sees the guessing without the table growing with it.
    const kept = await wrongCodeEvents.bump(id, { windowMs: WRONG_CODE_EVENTS_WINDOW_MS });
    if (kept.count <= WRONG_CODE_EVENTS) {
      await record(deps.storage, id, 'refused', caller,
        kept.count === WRONG_CODE_EVENTS ? { reason: 'wrong_code', further: 'not_recorded' } : { reason: 'wrong_code' });
    }
    return refuse(403, 'WRONG_CODE', 'That code does not open this share.');
  }
  return (await makerDeactivated(deps.storage, share)) ?? { ok: true, share };
}

/** A vault name from the share's name: letters, digits, underscore and hyphen, 64 at most. */
function vaultNameOf(name: string): string {
  const n = trimOf(name.replace(/[^A-Za-z0-9_-]+/g, '_'), '_').slice(0, 64);
  return n || 'SECRET';
}

export async function pickupShare(
  deps: ShareDeps, caller: CallerContext | null, id: string, body: Record<string, unknown>, from: LimitCaller | string = '',
): Promise<ShareResult<PickupResult>> {
  if (!SHARE_ID_RE.test(id)) return notFound();
  const share = await deps.storage.getSecretShare(id);
  if (!share) return notFound();
  const key = getEncryptionKey(deps.config);
  if (!key) return refuse(503, 'SECRET_STORE_UNAVAILABLE', 'This server has no encryption key configured.');
  const to = body.to === 'vault' ? 'vault' : 'reveal';

  // WHO. A caller with a role first; a code second.
  const members = await deps.storage.listSecretShareMembers(id);
  const roles = caller ? await shareRolesOf(deps.storage, caller, share, members) : null;
  if (caller && roles && (roles.pickup || roles.manage)) {
    const denied = scopeRefusal(caller); if (denied) return denied;
  }
  let via: 'named' | 'organism' | 'code' | null = roles?.via ?? null;
  const offered = typeof body.code === 'string' ? body.code : typeof body.code_verifier === 'string' ? body.code_verifier : '';
  if (!via && share.recipients.code && offered) {
    const verified = await verifyShareCode(deps, id, offered, from, caller);
    if (!verified.ok) return verified;
    if (share.codeLogin && !caller) return refuse(401, 'SIGN_IN_REQUIRED', 'The maker asked that this code is used signed in. Sign in and enter the code again.');
    if (caller) { const denied = scopeRefusal(caller); if (denied) return denied; }
    via = 'code';
  }
  if (!via) {
    // A named person's agent, where the maker did not allow agents, is told why.
    if (caller && roles?.agent && members.some(m => m.role === 'pickup' && m.ghii === caller.ownerGhii)) {
      return refuse(403, 'AGENTS_NOT_ALLOWED', 'The maker of this share did not allow agents to pick it up. Its person can pick it up signed in.');
    }
    if (share.recipients.code && !offered) return refuse(401, 'CODE_REQUIRED', 'This share opens with its pickup code.');
    if (roles?.manage) return refuse(403, 'NOT_A_RECIPIENT', 'You manage this share but did not name yourself as one who picks it up.');
    return notFound();
  }
  if (share.status !== 'ready') return gone(share);

  // WHAT. The protection decides; every check before the count.
  // An agent, an app grant or an ecosystem app: anything that is not the account holder in person.
  const isAgent = !!caller && !caller.isPerson;
  let vaultName = '';
  let vaultHost: string | null = null;
  if (share.protectionLevel === 'e2e') {
    if (to === 'vault') return refuse(400, 'E2E_NO_VAULT', 'An end-to-end share opens only on its recipient\'s own device, so this server cannot copy it into a vault. Open it on your device and store it yourself.');
    if (isAgent) return refuse(403, 'E2E_PERSON_ONLY', 'An end-to-end share opens only on its recipient\'s own device. An agent cannot open it.');
    if (via !== 'code' && !(share.e2eKeys ?? []).some(k => k.ghii === caller!.ownerGhii)) {
      return refuse(409, 'NO_DEVICE_KEY', 'This share was sealed for other devices than yours. Ask its maker to share it again to a device you have registered on the Vault page.');
    }
  } else if (to === 'vault') {
    if (!caller) return refuse(401, 'SIGN_IN_REQUIRED', 'Copying into a vault needs an account. Sign in, or reveal it instead.');
    if (share.secretFormat === 'file' || share.sizeBytes > SECRET_MAX_BYTES) {
      return refuse(400, 'TOO_LARGE_FOR_VAULT', `The vault holds values up to ${SECRET_MAX_BYTES} bytes that are sent in a request header, and this secret is a file or larger. Reveal it instead.`);
    }
    vaultName = typeof body.name === 'string' && body.name ? body.name : vaultNameOf(share.name);
    if (!SECRET_NAME_RE.test(vaultName)) return refuse(400, 'INVALID_SECRET_NAME', 'name is the vault name: letters, digits, underscore and hyphen, 1 to 64 characters.');
    if (body.host !== undefined && body.host !== null && body.host !== '') {
      vaultHost = normalizeSecretHost(body.host);
      if (!vaultHost) return refuse(400, 'INVALID_SECRET_HOST', 'host is the address the secret may be sent to, such as api.elevenlabs.io: no https://, no path.');
    }
    // The vault's own rule (routes/secrets.ts): replacing a secret or choosing its address is
    // secrets:manage, which the owner in person always has.
    if (!caller.has(SECRETS_MANAGE_SCOPE)) {
      const serviceHost = recipeHost(share.check?.service);
      if (vaultHost && vaultHost !== serviceHost) {
        return refuse(403, 'HOST_NEEDS_MANAGE', `Choosing the address a vault secret may be sent to needs the permission ${SECRETS_MANAGE_SCOPE}. `
          + 'Leave host out: the secret is stored without an address, and its first use asks your owner, with one press, where it may go. '
          + `${serviceHost ? `The address of the service this share was checked for, ${serviceHost}, may be given. ` : ''}Nothing was picked up.`);
      }
      if (await deps.storage.getSecret(caller.ownerGhii, vaultName)) {
        return refuse(409, 'VAULT_NAME_TAKEN', `Your owner's vault already holds a secret called ${vaultName}. Give another name (name), `
          + `or ask your owner to replace it: replacing a vault secret needs the permission ${SECRETS_MANAGE_SCOPE}. Nothing was picked up.`);
      }
    }
  } else if (share.protectionLevel === 'sealed' && isAgent) {
    return refuse(403, 'SEALED', 'This share is sealed: an agent may put it into its owner\'s vault (to: vault) and use it from there, but never receive its content. Its person can reveal it signed in.');
  }

  // THE COUNT.
  const claimed = await deps.storage.claimSecretSharePickup(id, new Date().toISOString());
  if (!claimed || !claimed.ciphertext) return gone((await deps.storage.getSecretShare(id)) ?? share);
  // A code holder, signed in or not, is shown the card: the other recipients and the note are the
  // business of the people the share names.
  const out: PickupResult = { share: caller && via !== 'code' ? shareView(claimed, roles ?? { manage: false, pickup: true, deposit: false }, null) : publicCard(claimed) };
  if (share.protectionLevel === 'e2e') {
    out.envelope = claimed.ciphertext;
    // The content key wrapped for the code (entry ghii 'code') or for this person's devices.
    const holder = via === 'code' ? 'code' : caller!.ownerGhii;
    out.wrapped_keys = (claimed.e2eKeys ?? []).filter(k => k.ghii === holder).map(k => ({ key_id: k.keyId, wrapped: k.wrapped }));
    out.code_salt = via === 'code' ? claimed.codeSalt : null;
  } else {
    const plain = decrypt(claimed.ciphertext, key);
    if (to === 'vault') {
      // A caller that may not replace a vault secret writes only a free name, in one step: the check
      // above answers early, and this write closes the gap a secret stored in between would fall into.
      const put = await putOwnerSecret(deps.storage, deps.config, caller!.ownerGhii, vaultName, plain,
        { host: vaultHost, by: caller!.principal, onlyIfAbsent: !caller!.has(SECRETS_MANAGE_SCOPE) });
      if (!put.ok) return put;
      out.vault = put.data;
      emitChange('secrets', caller!.ownerGhii);
    } else {
      out.content = share.secretFormat === 'file'
        ? { format: 'file', content_base64: plain, file_name: claimed.fileName, content_type: claimed.fileType }
        : { format: claimed.secretFormat, text: plain, file_name: null, content_type: null };
    }
  }
  await record(deps.storage, id, 'picked_up', caller, { to: share.protectionLevel === 'e2e' ? 'device' : to, via, ...(vaultName ? { vault_name: vaultName } : {}) });
  if (claimed.maxPickups !== null && claimed.pickups >= claimed.maxPickups) {
    if (await deps.storage.closeSecretShare(id, 'ended', new Date().toISOString(), null)) {
      await record(deps.storage, id, 'ended', null, { reason: 'pickups' });
    }
  }
  const base = deps.config.baseUrl.replace(/\/$/, '');
  await tellMaker(deps, claimed, 'picked_up', caller?.principal ?? 'code', `${base}/v1/secret-pickup?share=${id}`);
  emitChange('secret-shares', claimed.ownerGhii);
  return { ok: true, data: out };
}
