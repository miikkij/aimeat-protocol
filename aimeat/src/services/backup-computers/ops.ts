/**
 * @file src/services/backup-computers/ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person approves a computer of theirs to make backups of their account, and the
 *   computer gets a key for that and nothing else (Jouni, 2026-12-23).
 *
 *   THE APPROVAL. AIMEAT Desktop makes a random verifier, opens the approval page with the challenge
 *   (its SHA-256) and listens on the computer's own loopback address. The person, signed in, presses
 *   Allow. The page sends the one-time code to that loopback address, and the program exchanges the
 *   code and the verifier for its key. A link somebody else sent therefore gives that somebody
 *   nothing: the code goes to the reader's own computer, and only the verifier's maker can use it.
 *
 *   WHO MAY APPROVE. The person in person, in a session of their own. An agent, an app and a session
 *   that runs on an access token are refused: the key outlives the session, so a program must not be
 *   able to make itself one.
 *
 *   WHAT THE KEY DOES. It plans, starts, reads, downloads and removes an export of this account that
 *   this computer asked for. It opens no other endpoint (auth/credential-strategies.ts
 *   'backup-computer'). It works until the person removes the computer, and not while the account is
 *   deactivated.
 *
 *   WHAT ENDS IT. The person's press, the computer itself, and every act that ends the person's own
 *   sign-ins: a password reset, a password change and "sign out everywhere". The key gives out the
 *   whole account, so whoever had the account before a reset must not keep it. Its export ends with it.
 * @structure approveComputer · verifyCode · takeKey · verifyComputer · listComputers · removeComputer ·
 *   forgetComputer · forgetAllComputers · planBackup · startBackup · backupStatus · removeBackup
 * @usage const out = await approveComputer(deps, callerOf(req, nodeId, storage), { name, challenge });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (backup of an online account in AIMEAT Desktop).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { hashPartyKey, newPartyKey, partyKeyMatches } from '../parties/keys.js';
import { notify } from '../notify.js';
import { localAccountName } from '../../utils/gaii.js';
import { serialByKey } from '../../utils/serial-by-key.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { EXPORT_DOMAIN } from '../owner-export/runner.js';
import { cancelExportAskedBy, cancelExportFor, exportPlanFor, exportStatusFor, startExportFor, type ExportComputer } from '../owner-export/ops.js';
import { ID_RE, BACKUP_KEY_PREFIX, OWNER_RE } from './contract.js';
import { computerPrincipal, computerStanding } from '../backup-computers-record/standing.js';
import { backupComputers, CODE_SECONDS, isLive, MAX_COMPUTERS, type BackupComputer } from '../backup-computers-record/store.js';

export interface ComputerDeps { storage: Storage; config: AimeatConfig }

/** An approved computer whose key matched, as the backup endpoints read it. */
export interface ComputerContext extends ExportComputer { ownerGhii: string; id: string; name: string }

/** Thrown inside a record's update when the record no longer allows the change, so nothing is written. */
class ApprovalGone extends Error {}

type Refusal = { ok: false; status: number; code: string; message: string };
type Outcome = { ok: true; status?: number; data: Record<string, unknown> } | Refusal;
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

export const BACKUP_COMPUTER_NOTICE = 'backup_computer_approved';
const WALLET_PAGE = '/v1/profile#dataWallet';
/** Compared when there is no such computer, so an unknown one costs the same as a wrong key. */
const NO_COMPUTER_HASH = hashPartyKey(`${BACKUP_KEY_PREFIX}no-such-computer`);

const inPersonOnly = (c: CallerContext): Refusal | null =>
  (c.isPerson && c.via === 'session' ? null
    : refuse(403, 'OWNER_IN_PERSON', 'Only the account holder, signed in themselves, approves or removes a computer.'));

const view = (c: BackupComputer): Record<string, unknown> => ({
  id: c.id, name: c.name, approved_at: c.approved_at, connected: !!c.key_hash,
  ...(c.last_backup_at ? { last_backup_at: c.last_backup_at } : {}),
});

const tooMany = (): Refusal =>
  refuse(409, 'TOO_MANY_COMPUTERS', `An account has at most ${MAX_COMPUTERS} approved computers. Remove one you no longer use, then try again.`);

/** The person allows a computer: the one-time code its program exchanges for the key. */
export async function approveComputer(deps: ComputerDeps, c: CallerContext, body: { name: string; challenge: string }): Promise<Outcome> {
  // One at a time for an account, so approvals that arrive together are counted one after the other.
  return inPersonOnly(c) ?? serialByKey(`backup-computers ${c.ownerGhii}`, () => makeApproval(deps, c, body));
}

async function makeApproval(deps: ComputerDeps, c: CallerContext, body: { name: string; challenge: string }): Promise<Outcome> {
  const store = backupComputers(deps.storage);
  const all = await store.list(c.ownerGhii);
  // An approval nobody took a key for is over with its code; it is removed when the next one is made.
  for (const { key, value } of all) if (!isLive(value)) await store.delete(c.ownerGhii, key);
  if (all.filter(r => isLive(r.value)).length >= MAX_COMPUTERS) return tooMany();
  const id = `bc_${randomBytes(8).toString('hex')}`;
  const code = randomBytes(32).toString('base64url');
  const now = Date.now();
  await store.create(c.ownerGhii, id, {
    id, name: body.name, approved_at: new Date(now).toISOString(),
    pending: { code_hash: hashPartyKey(code), challenge: body.challenge, expires_at: new Date(now + CODE_SECONDS * 1000).toISOString() },
  });
  // Another process of the node has a queue of its own: an approval past the limit beside it is seen
  // by this count after the write and removed again, before its code has left the node.
  if ((await store.list(c.ownerGhii)).filter(r => isLive(r.value)).length > MAX_COMPUTERS) {
    await store.delete(c.ownerGhii, id);
    return tooMany();
  }
  return { ok: true, status: 201, data: { computer: { id, name: body.name }, owner: c.owner, code, expires_in: CODE_SECONDS } };
}

/** base64url(SHA-256(verifier)) equals the challenge, in constant time. */
function challengeMet(verifier: string, challenge: string): boolean {
  const a = createHash('sha256').update(verifier, 'utf8').digest();
  const b = Buffer.from(challenge, 'base64url');
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface CodeProof { code: string; code_verifier: string }
export interface ApprovalRef { owner: string; id: string }

const approvalGone = (): Refusal =>
  refuse(404, 'APPROVAL_NOT_VALID', 'This approval is not valid any more. Start again in AIMEAT Desktop.');

/** Does this approval still wait for its key, and do the code and the verifier belong to it? */
function codeOpens(c: BackupComputer | null, proof: CodeProof): c is BackupComputer {
  const p = c?.pending;
  return !!p && !c?.key_hash && Date.parse(p.expires_at) > Date.now()
    && partyKeyMatches(proof.code, p.code_hash) && challengeMet(proof.code_verifier, p.challenge);
}

/** Verify a one-time code against the route's :owner and :id. The code is not spent here. */
export async function verifyCode(deps: ComputerDeps, at: ApprovalRef, proof: CodeProof): Promise<{ ok: true; ctx: ApprovalRef } | Refusal> {
  if (!OWNER_RE.test(at.owner) || !ID_RE.test(at.id)) return approvalGone();
  const c = await backupComputers(deps.storage).get(`${at.owner}@${deps.config.nodeId}`, at.id);
  return codeOpens(c, proof) ? { ok: true, ctx: at } : approvalGone();
}

/**
 * The computer's program takes its key, once. The code is spent in the same write that stores the
 * key's hash, so two exchanges at once give one key.
 */
export async function takeKey(deps: ComputerDeps, at: ApprovalRef, proof: CodeProof): Promise<Outcome> {
  const ghii = `${at.owner}@${deps.config.nodeId}`;
  const full = `${BACKUP_KEY_PREFIX}${newPartyKey().key}`;
  let name = '';
  try {
    await backupComputers(deps.storage).update(ghii, at.id, live => {
      if (!codeOpens(live, proof)) throw new ApprovalGone();
      name = live.name;
      return { id: live.id, name: live.name, approved_at: live.approved_at, key_hash: hashPartyKey(full) };
    });
  } catch (err) {
    if (err instanceof ApprovalGone) return approvalGone();
    throw err;
  }
  emitChange(EXPORT_DOMAIN, ghii);
  // The person hears of every computer that got a key, so one they did not mean is seen and removed.
  await notify(deps.storage, ghii, {
    type: BACKUP_COMPUTER_NOTICE,
    title: 'A computer can now back up your account',
    body: `"${name}" can make and download backups of your account. If you do not know this computer, remove it in the Data Wallet.`,
    link: WALLET_PAGE,
    i18n: { key: BACKUP_COMPUTER_NOTICE, vars: { name } },
  }).catch(err => logger.warn('backup-computers: the person could not be told of the new computer', { error: String(err) }));
  return { ok: true, status: 201, data: { key: full, owner: at.owner, computer: { id: at.id, name } } };
}

const notApproved = (): Refusal =>
  refuse(401, 'UNAUTHORIZED', 'This computer is not approved for backups of this account, or its approval was removed. Approve it again in AIMEAT Desktop.');

/** Verify a computer's key against the route's :owner and :id. */
export async function verifyComputer(
  deps: ComputerDeps, rq: { authorization: string | undefined; owner: string; id: string },
): Promise<{ ok: true; ctx: ComputerContext } | Refusal> {
  const header = rq.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const wellFormed = token.startsWith(BACKUP_KEY_PREFIX) && token.length <= 200 && OWNER_RE.test(rq.owner) && ID_RE.test(rq.id);
  const ownerGhii = `${rq.owner}@${deps.config.nodeId}`;
  const computer = wellFormed ? await backupComputers(deps.storage).get(ownerGhii, rq.id) : null;
  const matches = partyKeyMatches(token, computer?.key_hash ?? NO_COMPUTER_HASH);
  if (!computer || !computer.key_hash || !matches) return notApproved();
  // A deactivated account's computer stops and works again on reactivation; a computer approved before
  // the account that now holds this name was made belonged to the earlier account.
  if (await computerStanding(deps.storage, ownerGhii, computer.id) !== 'approved') {
    return refuse(403, 'ACCOUNT_DISABLED', 'This account is not active, so no backup of it is made.');
  }
  const principal = computerPrincipal(rq.owner, computer.id, deps.config.nodeId);
  return { ok: true, ctx: { kind: 'backup-computer', principal, owner: rq.owner, ownerGhii, id: computer.id, name: computer.name } };
}

/** The account's approved computers. The person and their own agents read the list. */
export async function listComputers(deps: ComputerDeps, c: CallerContext): Promise<Outcome> {
  if (c.visitor || c.anonymous || c.kind === 'app' || c.kind === 'ecosystem') {
    return refuse(403, 'ACCESS_DENIED', 'The approved computers belong to the account: its holder and their agents read them.');
  }
  const all = (await backupComputers(deps.storage).list(c.ownerGhii)).map(r => r.value).filter(v => !!v.key_hash);
  return { ok: true, data: { computers: all.sort((a, b) => b.approved_at.localeCompare(a.approved_at)).map(view) } };
}

/** The person removes a computer: its key stops working at once. */
export async function removeComputer(deps: ComputerDeps, c: CallerContext, id: string): Promise<Outcome> {
  const no = inPersonOnly(c);
  if (no) return no;
  return forgetComputer(deps, c.ownerGhii, id);
}

/** Remove one computer's record: the person's press, or the computer giving up its own key. */
export async function forgetComputer(deps: ComputerDeps, ownerGhii: string, id: string): Promise<Outcome> {
  if (!ID_RE.test(id) || !await backupComputers(deps.storage).delete(ownerGhii, id)) {
    return refuse(404, 'NOT_FOUND', 'There is no such computer on this account.');
  }
  await endExportOf(deps, ownerGhii, id);
  emitChange(EXPORT_DOMAIN, ownerGhii);
  return { ok: true, data: { removed: id } };
}

/** The export the computer asked for is of no use to anyone else: its files are removed. */
async function endExportOf(deps: ComputerDeps, ownerGhii: string, id: string): Promise<void> {
  await cancelExportAskedBy(deps, ownerGhii, computerPrincipal(localAccountName(ownerGhii), id, deps.config.nodeId));
}

/**
 * Every computer of the account loses its approval: the acts that end the person's own sign-ins call
 * it (a password reset, a password change, "sign out everywhere"). Answers how many had a key.
 */
export async function forgetAllComputers(deps: ComputerDeps, ownerGhii: string): Promise<number> {
  const store = backupComputers(deps.storage);
  let ended = 0;
  // An approval that waits for its key goes too, or its code would make a key after the act.
  for (const { key, value } of await store.list(ownerGhii)) {
    if (await store.delete(ownerGhii, key) && value.key_hash) { ended++; await endExportOf(deps, ownerGhii, key); }
  }
  if (ended) emitChange(EXPORT_DOMAIN, ownerGhii);
  return ended;
}

// ── The backup itself: the account's data export, asked by the computer (services/owner-export/ops.ts) ──

/** The parts of the account with their sizes. */
export const planBackup = (deps: ComputerDeps, ctx: ComputerContext): Promise<Outcome> => exportPlanFor(deps, ctx, ctx.owner);
/** The account's export, with the download links when this computer asked for it. */
export const backupStatus = (deps: ComputerDeps, ctx: ComputerContext): Promise<Outcome> => exportStatusFor(deps, ctx, ctx.owner);
/** Stop or remove the export this computer asked for. */
export const removeBackup = (deps: ComputerDeps, ctx: ComputerContext): Promise<Outcome> => cancelExportFor(deps, ctx, ctx.owner);

/** Ask for an export of the chosen parts. */
export async function startBackup(deps: ComputerDeps, ctx: ComputerContext, body: { parts?: string[] }): Promise<Outcome> {
  const out = await startExportFor(deps, ctx, ctx.owner, body);
  if (!out.ok) return out;
  // The computer may have been removed while the sizes were measured: that removal found no export to
  // end, so this start ends its own. A removal after this read finds the export and ends it itself.
  if (await computerStanding(deps.storage, ctx.ownerGhii, ctx.id) === 'removed') {
    await endExportOf(deps, ctx.ownerGhii, ctx.id);
    return notApproved();
  }
  await noteBackup(deps, ctx);
  return out;
}

/** Remember when the computer asked for a backup. A computer removed meanwhile is not written back. */
async function noteBackup(deps: ComputerDeps, ctx: ComputerContext): Promise<void> {
  try {
    await backupComputers(deps.storage).update(ctx.ownerGhii, ctx.id, live => {
      if (!live) throw new ApprovalGone();
      return { ...live, last_backup_at: new Date().toISOString() };
    });
  } catch (err) {
    if (!(err instanceof ApprovalGone)) throw err;
  }
}
