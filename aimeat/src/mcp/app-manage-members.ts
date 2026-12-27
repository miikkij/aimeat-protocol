/**
 * @file src/mcp/app-manage-members.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The aimeat_app_manage actions over an app's roster, its carry plan, its audit log
 *   keeping, its development rights and its design spec, on the node's own MCP server. Each action
 *   calls the service its REST route calls (services/app/roster-ops.ts, app-roster-write.ts,
 *   app-audit-keep.ts, app-dev-grant-ops.ts, app-design-spec-ops.ts) with the session as the caller,
 *   and answers the same JSON the route answers under `data`, or the route's refusal as
 *   `CODE: message`.
 *
 *   The tool's fields are snake_case and the services read the routes' camelCase body
 *   (expires_at -> expiresAt, roster_visibility -> rosterVisibility, manage_roles -> manageRoles,
 *   dev_level -> level), as tool-dispatch/app-manage-call.ts sends them for the connector and the CLI.
 *   The owner defaults to the caller's own account, as there.
 * @structure appManageMemberAction(storage, config, caller, action, args, publishingApp?) → ToolAnswer | null
 * @usage const out = await appManageMemberAction(storage, config, caller, action, args, publishingApp); if (out) return out;
 * @version-history
 *   2026-12-20 — spec_history calls readDesignSpecHistoryFor, as GET .../design-spec/history does.
 *   2026-12-16 — move calls services/app/move-ops.ts moveAppFor, as POST /v1/apps/:owner/:filename/move does.
 *   v1.13.0 — 2026-12-07 — structure_clear: the owner removes an app's plan (clearPlanFor).
 *   v1.12.1 — 2026-12-03 — spec_set passes `confirm` to writeDesignSpecFor; it was dropped, so
 *     confirm: true without markdown was refused with "markdown is required". Every other action's
 *     pick was compared with its field list in tool-catalog/definitions/app-manage.ts.
 *   v1.11.0 — 2026-11-28 — rollback passes `publishingApp`, the app a role-'app' bearer names, to
 *     rollbackAppFor (secaudit2026nov26).
 *   v1.10.1 — 2026-11-28 — criteria_set passes `still_hold` to writeCriteriaFor.
 *   v1.12.0 — 2026-12-02 — compliance: what the law still asks of one app, or of the owner's apps in
 *     pages of 50 (services/app/compliance-ops.ts).
 *   v1.11.0 — 2026-12-01 — products_get, products_set, purchases and sale_check (services/app/product-ops.ts).
 *   v1.10.0 — 2026-11-27 — member_plan_set passes `sale`, the roles the owner sells (commerce/membership-sale.ts).
 *   v1.10.0 — 2026-11-28 — scenarios_set is gone with the node's playtest (Jouni, 2026-11-28).
 *   v1.9.0 — 2026-11-26 — scenarios_set calls writeScenariosFor (services/app/design-spec-ops.ts).
 *   v1.8.0 — 2026-11-26 — freshness calls appFreshnessFor (services/app/freshness.ts).
 *   v1.7.0 — 2026-11-26 — criteria_set calls writeCriteriaFor (services/app/design-spec-ops.ts).
 *   v1.6.0 — 2026-11-26 — rollback calls rollbackAppFor (services/app/rollback-ops.ts).
 *   v1.5.0 — 2026-11-01 — party_stop and party_resume call setAppPartyStatus (WP9d).
 *   v1.4.0 — 2026-11-01 — member_set passes `party`; parties, party_remove and party_registration_set call
 *     services/app-parties/owner.ts (plan doc-mvwxcas3dom3, D4.1 to D4.3).
 *   v1.3.0 — 2026-10-30 — structure_set passes `proposals` on.
 *   v1.2.0 — 2026-10-29 — structure, structure_set and plans call services/app-structure.ts.
 *   v1.1.0 — 2026-10-13 — scope_allowance and scope_allowance_remove call services/app-scope-allowance.ts.
 *   v1.0.0 — 2026-10-05 — Initial: aimeat_app_manage calls the service in place of the route over
 *     loopback HTTP (secaudit 2026-10, M6).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { AppOpCaller } from '../services/app-record/op-outcome.js';
import {
  listRoster, rosterMe, readCarryPlan, dismissGuest, sweepRoster, requestMembership, declineRequest,
  rosterAuditTrail, cancelInvite,
} from '../services/app/roster-ops.js';
import { setCarryPlan, setMember, removeRosterMember } from '../services/app/roster-write.js';
import { readProductsOp, setProductsOp, readSalesOp, readSaleCheckOp } from '../services/app/product-ops.js';
import { readAppComplianceOp, readOwnComplianceOp } from '../services/app/compliance-ops.js';
import { listAppBuilders, setAppBuilder, removeAppBuilder } from '../services/app/dev-grant-ops.js';
import { readDesignSpecFor, writeDesignSpecFor, readDesignSpecHistoryFor, writeCriteriaFor, clearDesignSpecFor } from '../services/app/design-spec-ops.js';
import { rollbackAppFor } from '../services/app/rollback-ops.js';
import { moveAppFor } from '../services/app/move-ops.js';
import { appFreshnessFor } from '../services/app/freshness.js';
import { readScopeAllowanceFor, removeScopeAllowanceFor } from '../services/app/scope-allowance.js';
import { readStructureFor, writePlanFor, clearPlanFor, listPlansFor } from '../services/app/structure.js';
import { archiveAuditFor, readAuditKeep, setAuditKeep } from '../services/app/audit-keep.js';
import { opAnswer, type ToolAnswer } from './app-manage-answers.js';
import { listAppParties, removeAppParty, setAppPartyStatus, setRegistration } from '../services/app-parties/owner.js';

type Args = Record<string, unknown>;

/** The named fields that are present. Absent means "leave it alone". */
function pick(args: Args, fields: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (args[f] !== undefined && args[f] !== null) out[f] = args[f];
  return out;
}

const present = (v: unknown): boolean => v !== undefined && v !== null;

/**
 * Run one roster, plan, audit-keeping, development-right or design-spec action; null when `action`
 * is none of them. The action's permission word was checked before this (requiredScopeForAction).
 */
export async function appManageMemberAction(
  storage: Storage, config: AimeatConfig, caller: AppOpCaller, action: string, args: Args,
  /** The app a role-'app' bearer of this request names; only rollback reads it. */
  publishingApp?: string,
): Promise<ToolAnswer | null> {
  const filename = String(args.filename ?? '');
  const ref = { owner: typeof args.owner === 'string' && args.owner ? args.owner : caller.owner, filename };
  // The tool has no owner field for these: the caller's own app.
  const ownRef = { owner: caller.owner, filename };
  const account = String(args.account ?? '');

  switch (action) {
    case 'members':
      return opAnswer(await listRoster(storage, config, caller, ref, pick(args, ['q', 'limit', 'offset'])));
    case 'member_set': {
      const body = pick(args, ['account', 'email', 'party', 'locale', 'role', 'level', 'note', 'offerings', 'days']);
      if (present(args.expires_at)) body.expiresAt = args.expires_at === '' ? null : args.expires_at;
      return opAnswer(await setMember(storage, config, caller, ref, body));
    }
    // The app's users without an account (services/app-parties/owner.ts), as their routes do.
    case 'parties':
      return opAnswer(await listAppParties({ storage, config }, caller, ownRef, pick(args, ['limit', 'offset'])));
    case 'party_remove':
      return opAnswer(await removeAppParty({ storage, config }, caller, ownRef, String(args.party_name ?? '')));
    case 'party_stop':
      return opAnswer(await setAppPartyStatus({ storage, config }, caller, ownRef, String(args.party_name ?? ''), 'stopped'));
    case 'party_resume':
      return opAnswer(await setAppPartyStatus({ storage, config }, caller, ownRef, String(args.party_name ?? ''), 'active'));
    case 'party_registration_set':
      return opAnswer(await setRegistration({ storage, config }, caller, ownRef, pick(args, ['open', 'role'])));
    case 'member_remove':
      return opAnswer(await removeRosterMember(storage, config, caller, ref, account));
    case 'member_decline':
      return opAnswer(await declineRequest(storage, config, caller, ref, account));
    case 'member_dismiss':
      return opAnswer(await dismissGuest(storage, config, caller, ref, account));
    case 'member_plan_get':
      return opAnswer(await readCarryPlan(storage, config, caller, ref));
    case 'member_plan_set': {
      const body = pick(args, ['roles', 'seats', 'terms', 'access', 'sale']);
      if (present(args.roster_visibility)) body.rosterVisibility = args.roster_visibility;
      if (present(args.manage_roles)) body.manageRoles = args.manage_roles;
      return opAnswer(await setCarryPlan(storage, config, caller, ref, body));
    }
    // What the app sells once to a buyer with no account (services/app/product-ops.ts), as its routes do.
    case 'products_get':
      return opAnswer(await readProductsOp(storage, config, caller, ref));
    case 'products_set':
      return opAnswer(await setProductsOp(storage, config, caller, ref, pick(args, ['products', 'open'])));
    case 'purchases':
      return opAnswer(await readSalesOp(storage, config, caller, ref, { limit: args.limit, offset: args.offset, status: args.status }));
    case 'sale_check':
      return opAnswer(await readSaleCheckOp(storage, config, caller, ref));
    // What the law still asks of one app, or of every app of the owner (services/app/compliance-ops.ts).
    case 'compliance':
      return opAnswer(filename
        ? await readAppComplianceOp(storage, config, caller, ref)
        // A page of 50 apps unless the caller names another: the answer grows with the owner's apps.
        : await readOwnComplianceOp(storage, config, caller, { limit: args.limit ?? 50, offset: args.offset }));
    case 'member_sweep':
      return opAnswer(await sweepRoster(storage, config, caller, ref));
    case 'member_me':
      return opAnswer(await rosterMe(storage, config, caller, ref));
    case 'member_request':
      return opAnswer(await requestMembership(storage, config, caller, ref, args.note));
    case 'member_audit':
      return opAnswer(await rosterAuditTrail(storage, config, caller, ref, { limit: args.limit, before: args.before }));
    case 'member_invite_cancel':
      return opAnswer(await cancelInvite(storage, config, caller, ref, String(args.invite_id ?? '')));
    case 'audit_archive':
      return opAnswer(await archiveAuditFor(storage, config, caller, ownRef, args.before));
    case 'audit_keep': {
      if (args.keep === undefined || args.keep === null || args.keep === '') return opAnswer(await readAuditKeep(storage, config, caller));
      const raw = String(args.keep).trim().toLowerCase();
      // "all" and "default" are words; anything else is read as the number it spells, and the
      // service refuses what is not a whole number.
      const keep = raw === 'all' ? 'all' : raw === 'default' ? null : Number(raw);
      return opAnswer(await setAuditKeep(storage, config, caller, keep));
    }
    case 'builders':
      return opAnswer(await listAppBuilders(storage, config, caller, ownRef));
    case 'builder_set':
      return opAnswer(await setAppBuilder(storage, config, caller, ownRef, account, { level: args.dev_level, ...pick(args, ['note']) }));
    case 'builder_remove':
      return opAnswer(await removeAppBuilder(storage, config, caller, ownRef, account));
    case 'spec':
      return opAnswer(await readDesignSpecFor(storage, config, caller, ref));
    case 'spec_set':
      return opAnswer(await writeDesignSpecFor(storage, config, caller, ref, pick(args, ['markdown', 'confirm', 'expected_revision'])));
    case 'spec_history':
      return opAnswer(await readDesignSpecHistoryFor(storage, config, caller, ref, pick(args, ['revision'])));
    case 'spec_clear':
      return opAnswer(await clearDesignSpecFor(storage, config, caller, ref));
    case 'criteria_set':
      return opAnswer(await writeCriteriaFor(storage, config, caller, ref, pick(args, ['criteria', 'still_hold', 'expected_revision'])));
    case 'freshness':
      return opAnswer(await appFreshnessFor(storage, config, caller, ref));
    case 'rollback':
      return opAnswer(await rollbackAppFor(storage, config, caller, ref, pick(args, ['version', 'note']), publishingApp));
    case 'move':
      return opAnswer(await moveAppFor(storage, config, caller, ownRef, pick(args, ['to'])));
    case 'structure':
      return opAnswer(await readStructureFor(storage, config, caller, ref));
    case 'structure_set':
      return opAnswer(await writePlanFor(storage, config, caller, ref, pick(args, ['name', 'purpose', 'data', 'choices', 'proposals', 'now', 'expected_revision'])));
    case 'structure_clear':
      return opAnswer(await clearPlanFor(storage, config, caller, ref));
    case 'plans':
      return opAnswer(await listPlansFor(storage, config, caller));
    case 'scope_allowance':
      return opAnswer(await readScopeAllowanceFor(storage, config, caller, ref));
    case 'scope_allowance_remove':
      return opAnswer(await removeScopeAllowanceFor(storage, config, caller, ref, args.words));
    default:
      return null;
  }
}
