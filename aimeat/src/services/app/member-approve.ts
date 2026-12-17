/**
 * @file src/services/app/member-approve.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Approving a person into an app's roster, or changing the role they hold: the act
 *   behind POST /v1/apps/:owner/:filename/members, and behind an app invitation that becomes a
 *   membership when its address is verified (services/app/member-invites.ts). Moved here from the
 *   route by extraction, so both callers run one implementation of the seat cap, the term, the carry
 *   plan, the grant reconciliation, the notification and the audit row.
 *
 *   The caller has already decided WHO may do this and validated the input (role shape, account,
 *   date); this file does the act and reports a refusal it can only find out here (SEATS_FULL).
 * @structure memberAddress · appDeepLink · appStem · ApproveMemberInput · approveMember · takeSeatLock ·
 *   approveInto
 * @usage const r = await approveMember(storage, config.nodeId, { appId, owner, filename, account, role, approvedBy, by, ownerGhii });
 * @version-history
 *   v1.2.1 — 2026-12-17 — The seat lock slides: it stands SEAT_LOCK_MS from the bump that takes it, so a
 *     lock taken late in a window no longer ends with that window (change proof, portion 24).
 *   v1.2.0 — 2026-12-17 —The seat count and the new row are one act under the role's seat lock (a
 *     window counter every process of the node shares); 409 SEATS_BUSY when the lock stays taken
 *     (security review portion 24, F-f4bbf15b7a).
 *   v1.1.0 — 2026-11-27 — Re-approving a member into the role they hold continues from the end of the
 *     running term, not from now; a purchase passes its paid term (`paid`) to the row
 *     (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 *   v1.0.2 — 2026-11-20 — The app name comes from services/app/app-ref.ts (appDisplayName) instead of a regex of this file's own; no change in behaviour.
 *   v1.0.1 — 2026-10-01 — A seat limit of 0 is refused as "the plan allows no seats", not "all 0 seats are taken".
 *   v1.0.0 — 2026-10-01 — Extracted from routes/app-members.ts POST .../members. Adds the role-change
 *     notification (A4), the notices in the member's language (B4) and the audit row (B2).
 */
import type { Storage } from '../../storage/interface.js';
import {
  getMember, putMember, removeRequest, forgetVisit, getCarryPlan, seatsTaken, slugOf, type AppMemberRecord, type MemberPaid,
} from './members.js';
import { syncGrantsForMember } from '../grant-sync.js';
import { recordAppAudit } from './audit.js';
import { sendMemberNotice } from './member-notices.js';
import { appDisplayName } from './app-ref.js';
import { windowCounter } from '../ephemeral-claims.js';

/**
 * The member's identity for a notification or a grant. A member of THIS node is stored by bare
 * account name and gets the node appended; an identity of another node already carries its own,
 * and appending this node's id to it named nobody.
 */
export const memberAddress = (account: string, nodeId: string) => (account.includes('@') ? account : `${account}@${nodeId}`);

/** A deep link back to the app, which is where every roster notification lands. */
export function appDeepLink(appId: string): string {
  const [o, f] = appId.split('/');
  return `/v1/apps/${encodeURIComponent(o ?? '')}/${encodeURIComponent(f ?? '')}?mode=inline`;
}

/** The app's file name without .html, as the notifications name the app. */
export const appStem = (filename: string) => appDisplayName(filename);

export interface ApproveMemberInput {
  appId: string;
  /** The app owner's account name, as in the route. */
  owner: string;
  filename: string;
  /** The person, lowercased bare account name (or an identity of another node). */
  account: string;
  role: string;
  level?: number;
  note?: string;
  /** The account that approved, kept on the row. */
  approvedBy: string;
  /** The principal that acted, for the audit row (a GHII or an agent's GAII). */
  by: string;
  /** The owner's bucket (resolveGhii), where the app's audit log lives. */
  ownerGhii: string;
  /** Offering ids named by a caller allowed to name them. Undefined applies the carry plan. */
  offerings?: string[];
  /** A term in days from now. */
  days?: number;
  /** Undefined when not given; null for a membership that does not lapse; else an ISO time. */
  expiresAt?: string | null;
  /** A bought term (commerce/membership-sale.ts). Undefined keeps the row's; an owner's own date clears it. */
  paid?: MemberPaid;
  /** A purchase tells the member it is paid and until when, also on a renewal they bought themselves. */
  notice?: 'purchased';
  /** Extra detail for the audit row, such as how the membership began. */
  auditDetail?: Record<string, string | number | boolean | null>;
}

export type ApproveMemberResult =
  | {
      ok: true; member: AppMemberRecord; created: boolean;
      access: { granted: unknown[]; revoked: unknown[]; unchanged: unknown[]; failed: unknown[] } | null;
    }
  | { ok: false; status: 409; code: 'SEATS_FULL' | 'SEATS_BUSY'; message: string };

/**
 * Approve the person as `role`, or change their role. Idempotent: approving somebody into the role
 * they hold renews the term. Notifies a new member that they were approved and an existing member
 * that their role changed; a renewal says nothing. Writes one audit row.
 */
export async function approveMember(storage: Storage, nodeId: string, input: ApproveMemberInput): Promise<ApproveMemberResult> {
  const { appId, account, role } = input;
  const before = await getMember(storage, appId, account);
  const plan = await getCarryPlan(storage, appId);

  // A seat count is a product decision with teeth. Refusing past the last seat, and saying how
  // many are taken, is the difference between a limit and a number in a settings screen.
  // Somebody already holding the role is not taking a new seat: this must not block a renewal.
  const cap = plan?.seats?.[role];
  // The count and the new row are one act under the role's seat lock: counted and written in two
  // steps, approvals or purchases at the same moment all passed the count (security review portion
  // 24, F-f4bbf15b7a). The lock is taken before the count and given back once the row is written.
  const seat = typeof cap === 'number' && (!before || before.role !== role) ? await takeSeatLock(appId, role) : null;
  if (seat === false) {
    return {
      ok: false, status: 409, code: 'SEATS_BUSY',
      message: `Other approvals into "${role}" are being made right now. Try again in a moment.`,
    };
  }
  try {
    if (seat) {
      const taken = await seatsTaken(storage, appId, role);
      if (taken >= cap!) {
        return {
          ok: false, status: 409, code: 'SEATS_FULL',
          message: cap === 0
            ? `The plan allows no "${role}" seats. Raise the seat count, or approve them into a different role.`
            : `All ${cap} "${role}" seats are taken (${taken} in use). Remove somebody, raise the seat count, `
              + 'or approve them into a different role.',
        };
      }
    }
    return await approveInto(storage, nodeId, input, before, plan);
  } finally {
    if (seat) await seat.release();
  }
}

/** How long a seat lock stands when its holder never gives it back (a process that stopped). */
const SEAT_LOCK_MS = 15_000;
/** How long an approval waits for the seat lock before it answers SEATS_BUSY: past SEAT_LOCK_MS, so a lock left behind has lapsed. */
const SEAT_WAIT_MS = 20_000;

/**
 * The seat lock of one role of one app, in the node's shared window counters (services/ephemeral-claims.ts),
 * so every process of the node takes the same lock: the bump that answers 1 holds it, any other gives
 * its count back and waits. False when the lock stayed taken for SEAT_WAIT_MS.
 */
async function takeSeatLock(appId: string, role: string): Promise<{ release: () => Promise<void> } | false> {
  const counter = windowCounter('app-seat-lock');
  const key = `${slugOf(appId)}\n${role}`;
  const until = Date.now() + SEAT_WAIT_MS;
  for (;;) {
    // Sliding: the lock stands SEAT_LOCK_MS from the bump that takes it. Counted from the window's
    // first bump, a lock taken late in a window ended with it and a second approval took the same
    // last seat (change proof, portion 24).
    const c = await counter.bump(key, { windowMs: SEAT_LOCK_MS, sliding: true });
    if (c.count === 1) return { release: () => counter.release(key) };
    await counter.release(key);
    if (Date.now() >= until) return false;
    await new Promise(resolve => setTimeout(resolve, 10 + Math.floor(Math.random() * 30)));
  }
}

/** The approval after the seat check: the term, the row, the grants, the notice and the audit row. */
async function approveInto(
  storage: Storage, nodeId: string, input: ApproveMemberInput,
  before: AppMemberRecord | null, plan: Awaited<ReturnType<typeof getCarryPlan>>,
): Promise<ApproveMemberResult> {
  const { appId, owner, account, role } = input;

  // How long the term runs. An explicit date wins; otherwise the role's declared length applies.
  // Re-approving somebody into the role they hold continues from the end of their running term, so
  // a renewal made before the end adds a whole term; a lapsed member (getMember answers null for one)
  // and a role change start from now.
  const term = plan?.terms?.[role];
  const runningEnd = before && before.role === role && before.expiresAt ? Date.parse(before.expiresAt) : NaN;
  const from = Number.isFinite(runningEnd) && runningEnd > Date.now() ? runningEnd : Date.now();
  let expiresAt: string | null | undefined;
  if (input.expiresAt !== undefined) {
    expiresAt = input.expiresAt;
  } else if (typeof input.days === 'number' && input.days > 0) {
    expiresAt = new Date(from + Math.floor(input.days) * 86400_000).toISOString();
  } else if (term?.days) {
    expiresAt = new Date(from + term.days * 86400_000).toISOString();
  } else if (!before) {
    expiresAt = null;
  }
  // What this role is carried on. An explicit list wins, because a caller who names one means it;
  // otherwise the app's declared plan applies. Without the plan an approval from the panel set a
  // role and carried nothing, so the member was billed at list price on every call while the panel
  // showed them approved.
  const carried = input.offerings ?? (plan?.roles[role] ?? (before ? undefined : []));
  const rec = await putMember(storage, {
    appId, account, role,
    level: input.level,
    note: input.note,
    approvedBy: input.approvedBy,
    offerings: carried,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(term?.renewal ? { renewal: term.renewal } : {}),
    // A purchase names its paid term. An owner's own end date is no longer the paid one.
    ...(input.paid ? { paid: input.paid } : input.expiresAt !== undefined && before?.paid ? { paid: null } : {}),
  });
  await removeRequest(storage, appId, account);
  // They are decided now, so they leave the guest list rather than appearing in two places.
  await forgetVisit(storage, appId, account);

  // The role decides WHAT they may reach; the grant is what lets them reach it without being
  // billed. Reconcile whenever there is a plan to reconcile AGAINST: an explicit list, a declared
  // plan, or an existing member whose set may now be wrong for their new role.
  const sync = (input.offerings || plan || before)
    ? await syncGrantsForMember(storage, {
        providerOwner: owner.toLowerCase(), providerGhii: `${owner}@${nodeId}`,
        consumer: memberAddress(account, nodeId), appId, role,
        offeringIds: rec.offerings, note: rec.note,
      })
    : null;

  // A new member (or a row that only carried a development right) is told they were approved; an
  // existing member is told their role changed; a renewal of the same role says nothing.
  const joined = !before || !before.role;
  const changed = !joined && before!.role !== role;
  const vars = { app: appStem(input.filename), by: input.approvedBy, role, from: before?.role ?? '' };
  if (input.notice === 'purchased' && rec.expiresAt) {
    await sendMemberNotice(storage, memberAddress(account, nodeId), 'purchased', { ...vars, date: rec.expiresAt }, { link: appDeepLink(appId), dates: ['date'] });
  } else if (joined) await sendMemberNotice(storage, memberAddress(account, nodeId), 'approved', vars, { link: appDeepLink(appId) });
  else if (changed) await sendMemberNotice(storage, memberAddress(account, nodeId), 'role_changed', vars, { link: appDeepLink(appId) });

  await recordAppAudit(storage, {
    ownerGhii: input.ownerGhii, filename: input.filename, by: input.by,
    action: changed ? 'member.role_changed' : 'member.approved',
    detail: { account, from: before?.role || null, to: role, ...(input.auditDetail ?? {}) },
  });

  return {
    ok: true, member: rec, created: !before,
    // Never a bare ok: an approval that carried less than it promised must say so here, because
    // the member finds out as a 402 on their first call otherwise.
    access: sync ? { granted: sync.granted, revoked: sync.revoked, unchanged: sync.unchanged, failed: sync.failed } : null,
  };
}
