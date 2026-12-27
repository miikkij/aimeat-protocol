/**
 * @file key-credentials.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description First-login credential issuance for provisioned-code ("key") accounts. A code key
 *   provisions an account whose emailed code IS its bootstrap password (see routes/organisms.ts).
 *   That code carries a leading "EXChex-" (a dash) and was never run through the strength validator,
 *   so it is a poor durable password AND its displayed form (an uppercase EXC_VIP_NN display name)
 *   does not match the real login username. On the account's FIRST successful sign-in we therefore
 *   ISSUE durable credentials: a freshly generated, validator-clean, dash-free password that replaces
 *   the code, delivered to the user as the exact login username + password. The credentials are
 *   returned to the just-authenticated owner in the login response, so the entry surface shows them.
 *   Nothing is mailed at the first sign-in: an address proven before it may be one that whoever knew
 *   the key proved (the developer's ruling 1 of 2026-11-08).
 *   The rotation runs exactly once, gated by the invitation flipping from pending → accepted.
 *
 *   THE MAIL WAITS FOR AN ADDRESS THE HOLDER PROVES. The address a code key names is chosen by whoever
 *   minted the key, and signing in with the key does not prove that the holder reads it, so the
 *   credentials mail is an owner mail like every other mail to the account's address (mail-gate.ts kind
 *   `owner`, owner-mail-address.ts provenOwnerAddress). When the address is not proven at the first
 *   sign-in, the issued password is kept sealed with the node's data key (encryption.ts encryptBound) in the
 *   pseudo-owner namespace NS_HELD, one record per account under HELD_KEY_PREFIX, which the data key's
 *   re-encrypt job lists (key-reencrypt/internal/sources.ts), and the login response says so
 *   (`email_held`, `email_note`). When the account then proves its address (routes/ghii/web-verify.ts,
 *   routes/ghii/recovery.ts), sendHeldKeyCredentials mails it once and deletes the record. A record is
 *   deleted unsent when the account's password changed since it was issued (the mailed password would
 *   no longer sign in), and it lapses after HELD_TTL_HOURS.
 * @structure IssuedKeyCredentials · NS_HELD · HELD_TTL_HOURS · pendingCodeInvitationOf · accountMadeBy ·
 *   keyCredentialsPending · notePreSignInAgentKey · takeCodeKey · giveBackCodeKey · withdrawCodeKey ·
 *   restoreCodeKey · issueFirstLoginKeyCredentials ·
 *   owePendingKeyCredentials · takeOwedKeyCredentials · forgetKeyCredentials · sendHeldKeyCredentials
 *
 *   AN AGENT KEY FROM BEFORE THE FIRST SIGN-IN STOPS AT IT. A mailbox proof (POST /v1/ghii/verify-email,
 *   GET /v1/ghii/magic-link/verify) hands out the account's app agent key without counting as the first
 *   sign-in, so whoever knew the code could take one with an address of their own. Each such key is
 *   recorded (notePreSignInAgentKey) and the first sign-in, by any road, rekeys that agent and ends its
 *   credentials; the answer says so (`agent_keys_ended`, `agent_keys_note`).
 * @usage
 *   const cred = await issueFirstLoginKeyCredentials(storage, config, ghiiRecord); // null if N/A
 *   await sendHeldKeyCredentials(storage, config, ghii);                           // after the address is proven
 * @version-history
 *   2026-12-25 — A first sign-in takes the key in one conditional write before it makes the password
 *     (takeCodeKey), and gives it back when the password write fails; the cancel takes it with the same
 *     condition (withdrawCodeKey, restoreCodeKey). Two first sign-ins at once made two passwords and
 *     only the last one stayed (security review portion 61a, coherence C1).
 *   2026-12-25 — forgetKeyCredentials, for an erased account (security review portion 53, F-b5668af62a).
 *   v1.3.2 — 2026-12-21 — The agent-key note calls the code an invitation code, the word the language
 *     context settled on for the code that makes an account (an app's access code is another thing).
 *   v1.3.1 — 2026-12-15 — endPreSignInAgentKeys ends each key through the shared endAgentApproval
 *     (services/owner/pat-approvals.ts): the agent's open MCP sessions close with its tunnel, and the
 *     post-quantum key pinned with the old key is cleared. Both stayed (coherence C4).
 *   v1.3.0 — 2026-11-08 — secaudit2026nov08b round 15. An agent key a mailbox proof handed out before
 *     the first sign-in stops at that sign-in (notePreSignInAgentKey, endPreSignInAgentKeys); the
 *     credentials carry agent_keys_ended and agent_keys_note.
 *   v1.2.1 — 2026-11-08 — secaudit2026nov08 round 14b. An address proven before the first sign-in no
 *     longer gets the credentials mail at that sign-in; the login response carries them (ruling 1).
 *   v1.2.0 — 2026-11-08 — secaudit2026nov08 round 14. The first sign-in is decided by the key's
 *     invitation for every sign-in road (services/owner-session.ts establishOwnerSession): a link or an
 *     identity provider replaces the key at once and the details wait for that session's screen
 *     (owePendingKeyCredentials, takeOwedKeyCredentials, POST /v1/ghii/key-credentials). A key acts only
 *     on the account it made and only while pending (pendingCodeInvitationOf, accountMadeBy). The held
 *     mail goes only to an address whose proof started after the first sign-in.
 *   v1.1.2 — 2026-11-06 — keyCredentialsPending(): POST /v1/ghii/verify-email raised the login count of
 *     a key holder who confirmed the address before the first sign-in, so that sign-in was not the
 *     first and the key stayed the password.
 *   v1.1.1 — 2026-11-05 — A held record's key is HELD_KEY_PREFIX and the GHII, so the re-encrypt job of
 *     decision 4a lists and reseals it (codebase analysis 2026-11-03, decisions 4a and 14a of 2026-11-05).
 *   v1.1.0 — 2026-11-05 — The credentials mail goes as an owner mail, to the proven address only; an
 *     unproven address holds the password until the address is verified (codebase analysis
 *     2026-11-03, decision 14a of 2026-11-05).
 *   2026-11-04 — The running mail service is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveEmailService (codebase analysis 2026-11-03, item D-i).
 *   v1.0.1 — 2026-11-04 — The credentials mail goes through mail-gate.ts sendMail as sign-in mail
 *     (codebase analysis 2026-11-03, item B3).
 *   v1.0.0 — 2026-07-07 — Initial (TARGET-011 VIP-session: real login + clear credentials).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, GHIIRecord } from '../../storage/interface.js';
import type { InvitationRecord } from '../../storage/repositories/invitation.repository.js';
import { hashPassword } from '../sign-in/password.js';
import { generateReadablePassword } from '../../utils/password-generation.js';
import { nodeContext } from '../node/context.js';
import { sendMail, type MailMessage } from '../mail-gate.js';
import { getEncryptionKey, encryptBound, decryptBound } from '../encryption.js';
import { provenOwnerAddress } from '../email/owner-mail-address.js';
import { logger } from '../../utils/logger.js';
import { endAgentApproval, type PatApprovalHooks } from './pat-approvals.js';
import { updateRecord } from '../record-cas.js';
import { randomBytes } from 'node:crypto';

export interface IssuedKeyCredentials {
  username: string;   // exact login username (bare owner name), shown verbatim
  password: string;   // freshly issued, validator-clean, dash-free password
  email_sent: boolean;
  /** Present when the mail was not sent because the account's address is not proven yet. */
  email_held?: boolean;
  /** Present with email_held: what happens to the mail, in a sentence the entry surface shows. */
  email_note?: string;
  /** Present when agent keys handed out before this sign-in stopped working at it: how many. */
  agent_keys_ended?: number;
  /** Present with agent_keys_ended: a sentence the entry surface shows. */
  agent_keys_note?: string;
}

/**
 * Pseudo-owner namespace of the held credentials, one record per account. It has no '@', so no memory
 * route or tool addresses it (as services/agent/port-redirect.ts NS_AGENT_PORT).
 */
export const NS_HELD = 'key-credentials-held';

/**
 * The key of an account's held record is this prefix and its GHII. The prefix is what lets the data
 * key's re-encrypt job (key-reencrypt/internal/sources.ts) list every held record, since it lists memory by key
 * prefix.
 */
export const HELD_KEY_PREFIX = 'key-credentials-held.';
export const heldKey = (ghii: string): string => `${HELD_KEY_PREFIX}${ghii}`;

/** How long a held password waits for the address to be verified. */
export const HELD_TTL_HOURS = 30 * 24;

const HELD_NOTE = 'The email with these sign-in details was not sent, because this account\'s email address is not verified yet. '
  + 'It is sent when you verify the address. Keep the password shown here until then.';
const NOT_HELD_NOTE = 'The email with these sign-in details was not sent, because this account\'s email address is not verified yet. '
  + 'Keep the password shown here: this node cannot send it later.';

const AGENT_KEYS_NOTE = 'Before this sign-in, an email address was confirmed with the invitation code, and an agent key for this account was given out then. '
  + 'That key no longer works.';

interface HeldRecord { sealed: string; invitationId: string; passwordHash: string }

/**
 * The agent keys a mailbox proof handed out while the code was still the account's password
 * (routes/ghii/web-verify.ts: POST /v1/ghii/verify-email and GET /v1/ghii/magic-link/verify do not
 * count as the first sign-in). Whoever knew the code could prove an address of their own and take
 * such a key, so the first sign-in ends it (secaudit2026nov08b round 15,
 * pre-first-sign-in-app-agent-key-survives-rotation). One record per account in NS_HELD; it holds
 * public keys only.
 */
const PRE_SIGN_IN_AGENTS_PREFIX = 'key-credentials-pre-sign-in-agents.';
const preSignInAgentsKey = (ghii: string): string => `${PRE_SIGN_IN_AGENTS_PREFIX}${ghii}`;
interface PreSignInAgents { agents: Array<{ gaii: string; publicKey: string }> }

/**
 * Record that the agent `gaii` of the account `ghii` was given the key whose public half is
 * `publicKey` before the account's first sign-in. Called by the mailbox proofs only while
 * keyCredentialsPending is true. Throws on a write failure, so the caller answers no key it could not
 * record.
 */
export async function notePreSignInAgentKey(storage: Storage, ghii: string, gaii: string, publicKey: string): Promise<void> {
  // Written on the version read, so two proofs at once both stay listed. No lapse: a code key waits
  // for its holder without an end date, and the first sign-in deletes this record.
  await updateRecord<PreSignInAgents>(storage, NS_HELD, preSignInAgentsKey(ghii),
    v => ({ agents: Array.isArray((v as PreSignInAgents | null | undefined)?.agents) ? (v as PreSignInAgents).agents : [] }),
    cur => ({ agents: [...cur.agents.filter(a => a.gaii !== gaii), { gaii, publicKey }] }),
    { tag: 'system', ttlHours: null });
}

/**
 * At the first sign-in: every agent key recorded by notePreSignInAgentKey stops, as POST
 * /v1/agents/:gaii/rekey stops a key. The agent gets a new key nobody holds, every credential issued
 * to it before now is refused (credentialsValidAfter, auth/agent-alive.ts), its session rows and MCP
 * OAuth refresh tokens end, and its connector tunnel and open MCP sessions close. The agent itself, its permissions and
 * what it wrote stay; the holder gets a fresh key with a sign-in link or by rekeying it. An agent
 * whose key changed since, or that is not this account's, is left alone (a later account of the name
 * has keys of its own). Answers how many keys stopped.
 */
async function endPreSignInAgentKeys(storage: Storage, ghii: GHIIRecord): Promise<number> {
  const row = await storage.getMemory(NS_HELD, preSignInAgentsKey(ghii.ghii));
  if (!row) return 0;
  const listed = (row.value as PreSignInAgents | null)?.agents ?? [];
  let ended = 0;
  for (const { gaii, publicKey } of listed) {
    const agent = await storage.getAgent(gaii);
    if (!agent || agent.owner !== ghii.username || agent.publicKey !== publicKey) continue;
    // The shared cut (services/owner/pat-approvals.ts endAgentApproval): a key nobody holds, the post-quantum
    // pin cleared, the stamp, the session rows and MCP OAuth refresh tokens gone, and the tunnel and the
    // open MCP sessions closed. The MCP sessions stayed open here, and heard the agent's change events
    // until they went idle (coherence C4).
    await endAgentApproval(storage, gaii, LIVE_CONNECTIONS);
    ended++;
  }
  await storage.deleteMemory(NS_HELD, preSignInAgentsKey(ghii.ghii));
  return ended;
}

/**
 * The agent's live connections, closed through the node context: its connector tunnel and its open MCP
 * sessions (services/node/context.ts), as routes/agents/pat-approval-hooks.ts closes them for a route.
 */
const LIVE_CONNECTIONS: PatApprovalHooks = {
  closeConnections(principal: string): void {
    try { nodeContext().tunnel?.closeForGaii(principal, 'rekeyed'); } finally { nodeContext().mcpSessions?.closeForGaii(principal); }
  },
};

/** The two answer fields that say agent keys stopped; none when none did. */
const agentKeysAnswer = (ended: number): Pick<IssuedKeyCredentials, 'agent_keys_ended' | 'agent_keys_note'> =>
  ended > 0 ? { agent_keys_ended: ended, agent_keys_note: AGENT_KEYS_NOTE } : {};

/** The context a held password is sealed under: it opens only for this account and this key invitation. */
export const heldContext = (ghii: string, invitationId: string): string => `key-credentials-held:${ghii}:${invitationId}`;

/** The credentials mail, as the first sign-in and the held send both write it. */
async function credentialsMessage(storage: Storage, config: AimeatConfig, inv: InvitationRecord, ghii: GHIIRecord, password: string): Promise<MailMessage> {
  const org = inv.organismId ? await storage.getOrganism(inv.organismId) : null;
  return { form: 'key-credentials', args: {
    username: ghii.username,
    password,
    orgName: org?.name || 'AIMEAT',
    loginUrl: config.baseUrl,
  }, locale: ghii.locale };
}

/** Keep the issued password, sealed, until the account proves its address. False when the node has no data key. */
async function holdCredentials(storage: Storage, config: AimeatConfig, inv: InvitationRecord, ghii: GHIIRecord, password: string, passwordHash: string): Promise<boolean> {
  const key = getEncryptionKey(config);
  if (!key) return false;
  const now = new Date().toISOString();
  const value: HeldRecord = { sealed: encryptBound(password, key, heldContext(ghii.ghii, inv.id)), invitationId: inv.id, passwordHash };
  await storage.setMemory({
    key: heldKey(ghii.ghii), ownerGaii: NS_HELD, value, visibility: 'private', tags: ['system'],
    ttlHours: HELD_TTL_HOURS, version: 1, createdAt: now, updatedAt: now,
  });
  return true;
}

/**
 * The code invitation that provisioned the account holding `username` now, while it is still pending;
 * null otherwise. The invitation names the account by its bare name, which is released for reuse when
 * the account is erased, so the account must be the one the key made: registered at or before the
 * invitation, the test services/account/instance.ts heldSince makes. A later holder of the name is not
 * the key's account, and a cancelled or expired key has no account any more (secaudit2026nov08 round
 * 14). A missing creation time on either side shows no change of person and keeps the invitation.
 */
export async function pendingCodeInvitationOf(storage: Storage, account: Pick<GHIIRecord, 'username' | 'createdAt'>): Promise<InvitationRecord | null> {
  const inv = await storage.getCodeInvitationByProvisionedOwner(account.username);
  if (!inv || inv.status === 'cancelled' || inv.status === 'expired') return null;
  return accountMadeBy(account, inv) ? inv : null;
}

/**
 * Whether `account` is the one the code invitation `inv` provisioned: registered at or before the
 * invitation (the key makes the account first, then records the invitation). A later holder of the
 * name was registered after it. A missing time on either side answers true.
 */
export function accountMadeBy(account: Pick<GHIIRecord, 'createdAt'>, inv: Pick<InvitationRecord, 'createdAt'>): boolean {
  const named = Date.parse(inv.createdAt ?? '');
  const registered = Date.parse(account.createdAt ?? '');
  return !(Number.isFinite(named) && Number.isFinite(registered) && registered > named);
}

/**
 * Whether `username` is a code key's account whose first sign-in has not happened yet: its invitation
 * is not accepted, so the key is still its password. An address confirmed before that sign-in
 * (routes/ghii/web-verify.ts) must not count as it, or the key is never replaced. False on a read failure.
 */
export async function keyCredentialsPending(storage: Storage, nodeId: string, username: string): Promise<boolean> {
  try {
    const account = await storage.getGHII(`${username}@${nodeId}`);
    const inv = account ? await pendingCodeInvitationOf(storage, account) : null;
    return !!inv && !inv.acceptedBy;
  } catch (err) {
    // The caller counts the entry as a sign-in, as before this check existed.
    logger.warn('keyCredentialsPending: the code invitation could not be read', { username, error: (err as Error).message });
    return false;
  }
}

/**
 * Take a code key at its first sign-in: name the account on its invitation in one conditional write,
 * which holds only while no account is named yet. Of several first sign-ins at once, and a cancel at
 * the same moment (withdrawCodeKey), one takes it. The status stays as it was (see
 * issueFirstLoginKeyCredentials). False when another took it first.
 */
async function takeCodeKey(storage: Storage, inv: InvitationRecord, ghii: GHIIRecord): Promise<boolean> {
  const at = new Date().toISOString();
  return !!(await storage.updateInvitationIf(inv.id, { status: inv.status, unused: true }, { acceptedAt: at, acceptedBy: ghii.username }));
}

/**
 * Give a code key back after a first sign-in took it and failed before the password was written, so
 * the next sign-in is the first one. Nothing else can change the row while it is taken: a cancel and
 * another sign-in ask that no account is named.
 */
async function giveBackCodeKey(storage: Storage, inv: InvitationRecord): Promise<void> {
  await storage.updateInvitationIf(inv.id, { status: inv.status }, { acceptedAt: null, acceptedBy: null })
    .catch((err: Error) => logger.warn('A code key could not be given back after a failed first sign-in', { invitation: inv.id, error: err.message }));
}

/**
 * Withdraw a code key nobody has signed in with: the cancel's one conditional write. A first sign-in
 * that took the key holds it, so the cancel answers null and leaves the account alone (coherence C1).
 * The caller has decided that the key is theirs to cancel. `accountStands` false: the account the key
 * made is gone (a later holder of the name is somebody else), so nobody can sign in with it first, and
 * a pending key is withdrawn whoever it names.
 */
export async function withdrawCodeKey(
  storage: Pick<Storage, 'updateInvitationIf'>, invId: string, accountStands = true,
): Promise<InvitationRecord | null> {
  return await storage.updateInvitationIf(invId, accountStands ? { status: 'pending', unused: true } : { status: 'pending' }, { status: 'cancelled' });
}

/** Make a withdrawn code key pending again, when the cancel could not remove its account. */
export async function restoreCodeKey(storage: Pick<Storage, 'updateInvitationIf'>, invId: string): Promise<void> {
  await storage.updateInvitationIf(invId, { status: 'cancelled' }, { status: 'pending' });
}

/**
 * If `ghii` is a provisioned-code account signing in for the first time, rotate its bootstrap code to
 * a durable clean password, flip the invitation to accepted (so this happens once), and return the
 * issued credentials (not mailed now; held for an unproven address until the holder proves one).
 * Returns null for any account not created by a code key or already activated. Never throws —
 * a failure here must not break login.
 */
export async function issueFirstLoginKeyCredentials(
  storage: Storage,
  config: AimeatConfig,
  ghii: GHIIRecord,
): Promise<IssuedKeyCredentials | null> {
  try {
    const inv = await pendingCodeInvitationOf(storage, ghii);
    // Only a code invite whose credentials have NOT yet been issued qualifies. acceptedBy is the
    // once-only gate; we deliberately leave status as 'pending' (code-key activation is derived from
    // lastLoginAt, the per-inviter quota counts pending keys, and the keys list filters on pending —
    // flipping status here would silently free a quota slot and drop the key from that list).
    if (!inv || inv.acceptedBy) return null;
    // The once-only gate is taken before the password is made: of two first sign-ins at once, the one
    // that takes it rotates the password, and the other answers nothing (coherence C1).
    if (!(await takeCodeKey(storage, inv, ghii))) return null;

    // An agent key a mailbox proof handed out while the code was the password stops first, and the
    // password is rotated away from the dash-carrying code. When either throws, the key is given back
    // and the next sign-in is the first one again.
    let password: string, passwordHash: string, agentKeysEnded: number;
    try {
      agentKeysEnded = await endPreSignInAgentKeys(storage, ghii);
      password = generateReadablePassword();
      passwordHash = await hashPassword(password);
      await storage.updateGHII(ghii.ghii, { passwordHash });
    } catch (err) {
      await giveBackCodeKey(storage, inv);
      throw err;
    }

    // The credentials are in the login response. An address proven before this first sign-in gets no
    // mail: whoever knew the key could prove an address of their own on the account before the holder
    // signed in (the developer's ruling 1 of 2026-11-08, secaudit2026nov08 round 14b). An unproven
    // address holds the password until the holder proves an address with a code asked for after this
    // sign-in (sendHeldKeyCredentials).
    const emailSvc = nodeContext().email;
    const agentKeys = agentKeysAnswer(agentKeysEnded);
    if (!emailSvc?.enabled || provenOwnerAddress(ghii)) return { username: ghii.username, password, email_sent: false, ...agentKeys };
    const held = await holdCredentials(storage, config, inv, ghii, password, passwordHash);
    return { username: ghii.username, password, email_sent: false, email_held: held, email_note: held ? HELD_NOTE : NOT_HELD_NOTE, ...agentKeys };
  } catch (err) {
    logger.warn('First-login key-credential issuance failed', { error: (err as Error).message });
    return null;
  }
}

/** The key of the marker that says a first sign-in's details wait for that session's screen. */
const OWED_KEY_PREFIX = 'key-credentials-owed.';
const owedKey = (ghii: string): string => `${OWED_KEY_PREFIX}${ghii}`;
/** How long the details wait for the screen of the session that signed in. */
export const OWED_TTL_HOURS = 24;

interface OwedRecord { invitationId: string; sessionId: string; passwordHash: string; back: string | null; agentKeysEnded?: number }

/**
 * A code key's first sign-in by a road that answers with a redirect (an emailed sign-in link, an
 * identity provider): the key stops being the password AT ONCE (it is replaced by a random one that
 * nobody holds), the invitation is accepted, and a marker says the new details wait for the screen of
 * the session `sessionId` (takeOwedKeyCredentials). Nothing secret is stored: the password is made
 * when the screen asks for it. Answers whether this was such a first sign-in. Never throws.
 */
export async function owePendingKeyCredentials(storage: Storage, ghii: GHIIRecord, sessionId: string, back: string | null): Promise<boolean> {
  try {
    const inv = await pendingCodeInvitationOf(storage, ghii);
    if (!inv || inv.acceptedBy) return false;
    // As at a password first sign-in (issueFirstLoginKeyCredentials): the key is taken first, then the
    // agent keys end and the password is replaced, and a failure there gives the key back.
    if (!(await takeCodeKey(storage, inv, ghii))) return false;
    let agentKeysEnded: number, passwordHash: string;
    try {
      agentKeysEnded = await endPreSignInAgentKeys(storage, ghii);
      passwordHash = await hashPassword(randomBytes(32).toString('base64url'));
      await storage.updateGHII(ghii.ghii, { passwordHash });
    } catch (err) {
      await giveBackCodeKey(storage, inv);
      throw err;
    }
    const now = new Date().toISOString();
    const value: OwedRecord = { invitationId: inv.id, sessionId, passwordHash, back, ...(agentKeysEnded > 0 ? { agentKeysEnded } : {}) };
    await storage.setMemory({
      key: owedKey(ghii.ghii), ownerGaii: NS_HELD, value, visibility: 'private', tags: ['system'],
      ttlHours: OWED_TTL_HOURS, version: 1, createdAt: now, updatedAt: now,
    });
    return true;
  } catch (err) {
    logger.warn('First sign-in key step failed', { error: (err as Error).message });
    return false;
  }
}

/**
 * The screen of the session that completed a code key's first sign-in asks for its details: a new
 * password is made and set now, and answered once with the place the sign-in was going to. Null when
 * nothing waits for this session, the wait lapsed, or the password was changed in between (then the
 * person already has a password of their own). Shown, never mailed (the developer's ruling 1 of
 * 2026-11-08).
 */
export async function takeOwedKeyCredentials(
  storage: Storage, ghii: string, sessionId: string,
): Promise<{ credentials: IssuedKeyCredentials; back: string | null } | null> {
  const row = await storage.getMemory(NS_HELD, owedKey(ghii));
  const owed = row?.value as OwedRecord | null | undefined;
  if (!row || !owed || owed.sessionId !== sessionId) return null;
  await storage.deleteMemory(NS_HELD, owedKey(ghii));
  const lapsed = !!row.createdAt && Date.now() > Date.parse(row.createdAt) + OWED_TTL_HOURS * 3_600_000;
  const rec = await storage.getGHII(ghii);
  if (lapsed || !rec || rec.passwordHash !== owed.passwordHash) return null;
  const password = generateReadablePassword();
  await storage.updateGHII(ghii, { passwordHash: await hashPassword(password) });
  return { credentials: { username: rec.username, password, email_sent: false, ...agentKeysAnswer(owed.agentKeysEnded ?? 0) }, back: owed.back };
}

/**
 * Remove every record of this file that names an erased account for good, a used one in the bin too:
 * the sealed password, the agent keys and the waiting details (services/owner/erasure.ts). Answers how many.
 */
export function forgetKeyCredentials(storage: Storage, ghii: string): Promise<number> {
  return storage.bulkDeleteMemory([heldKey(ghii), preSignInAgentsKey(ghii), owedKey(ghii)].map(key => ({ ownerGaii: NS_HELD, key })));
}

/**
 * Mail the credentials held for `ghii`, once its address is proven. Called where an address is
 * verified, beside applyAppInvitesForVerifiedEmail, and best-effort in the same way: it never throws.
 * While the address is still not proven the record keeps waiting. Once it is, the record is deleted
 * whatever follows, so the mail goes at most once; nothing is sent when the password changed since it
 * was issued or when the record lapsed. Answers whether a mail left.
 */
export async function sendHeldKeyCredentials(storage: Storage, config: AimeatConfig, ghii: string, proofStartedAt?: string): Promise<boolean> {
  try {
    const row = await storage.getMemory(NS_HELD, heldKey(ghii));
    if (!row) return false;
    // Only a proof STARTED after the first sign-in: a code asked for before it (by anyone who knew the
    // key, through attach-email) and confirmed after it does not receive the password
    // (secaudit2026nov08 round 14). The record keeps waiting for a proof the holder starts. Both routes
    // that prove an address pass the time their code was asked for.
    if (proofStartedAt !== undefined) {
      const started = Date.parse(proofStartedAt);
      if (!Number.isFinite(started) || !row.createdAt || started <= Date.parse(row.createdAt)) return false;
    }
    const rec = await storage.getGHII(ghii);
    // Still unproven: the record keeps waiting (the callers call this after the address is proven).
    if (rec && !provenOwnerAddress(rec)) return false;
    await storage.deleteMemory(NS_HELD, heldKey(ghii));
    const held = row.value as HeldRecord | null;
    const lapsed = !!row.createdAt && Date.now() > Date.parse(row.createdAt) + HELD_TTL_HOURS * 3_600_000;
    if (!held?.sealed || lapsed) return false;
    // A password the person has changed since no longer signs in, and is not mailed.
    if (!rec || rec.passwordHash !== held.passwordHash) return false;
    const inv = await pendingCodeInvitationOf(storage, rec);
    const key = getEncryptionKey(config);
    if (!inv || inv.id !== held.invitationId || !key) return false;
    const password = decryptBound(held.sealed, key, heldContext(ghii, inv.id));
    const emailSvc = nodeContext().email;
    return await sendMail(emailSvc, { kind: 'owner', account: rec }, await credentialsMessage(storage, config, inv, rec, password)) === 'sent';
  } catch (err) {
    logger.warn('Held key-credential mail failed', { error: (err as Error).message });
    return false;
  }
}
