/**
 * @file src/services/app/compliance-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner reads what the law still asks of their apps (compliance-check.ts), with the
 *   caller as data, so the REST routes (routes/apps/compliance.ts) and the MCP tool aimeat_app_manage
 *   (action compliance) run one implementation:
 *
 *   - readAppComplianceOp   one app: its open matters and the prompt for the owner's AI
 *   - readOwnComplianceOp   every app of the caller's account, the apps with a duty first
 *
 *   Each is the owner's: the caller's account is the app's account (rosterContext), whichever of the
 *   owner's principals calls. A scope word is the surface's to check before this.
 * @structure readAppComplianceOp · readOwnComplianceOp
 * @usage sendAppOp(res, config.nodeId, await readAppComplianceOp(storage, config, req.auth!, { owner, filename }));
 * @version-history
 *   2026-12-24 — What the compliance records say goes to a caller that holds compliance:read, or to the
 *     owner in person (F-e0c20c7be6); apps that could not be read are named (F-7e88f1e0c8,
 *     F-0a949213ed; security review portion 52).
 *   2026-12-07 — The not-found answer names the app as sent (appNotFoundMessage; wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   v1.0.0 — 2026-12-02 — Initial (wish-compliance-asiat-n-kyviin-app-catalogin-listaan-ja-sovelluks).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { rosterContext, rosterBucketOf, type RosterCaller } from '../app-rights/roster-context.js';
import { done, refuse, type AppOpOutcome } from '../app-record/op-outcome.js';
import { appCompliance, ownAppsCompliance, compliancePrompt, matterPrompt, type ComplianceReader } from './internal/compliance-check.js';
import { holdsComplianceWord } from '../compliance/docs-access.js';
import { resolveIdentity, isForeignPrincipal } from '../../utils/gaii.js';
import { bareOwner } from '../app-members/members.js';
import { appNotFoundMessage } from '../app-record/app-ref.js';

export interface AppRefIn { owner: string; filename: string }

/**
 * What of the check this caller reads. app:write opens the check; the records of requests, breaches and
 * processing behind it are compliance documents, with the permission GET /v1/compliance/gaps asks for.
 */
const readerOf = (caller: RosterCaller): ComplianceReader => ({ documents: holdsComplianceWord(caller) });

export async function readAppComplianceOp(storage: Storage, config: AimeatConfig, caller: RosterCaller, ref: AppRefIn): Promise<AppOpOutcome> {
  const c = await rosterContext(storage, config, caller, ref.owner, ref.filename);
  if (!c.ok) return c;
  if (!c.isOwner) return refuse(403, 'FORBIDDEN', 'Only the app\'s owner reads what the law still asks of it.');
  const record = await storage.getApp(await rosterBucketOf(storage, config, c.owner), c.filename);
  if (!record) return refuse(404, 'NOT_FOUND', appNotFoundMessage(ref.filename));
  const view = await appCompliance({ storage, config }, record, readerOf(caller));
  return done({
    ...view,
    matters: view.matters.map(m => ({ ...m, prompt: matterPrompt(view, m, config.baseUrl) })),
    prompt: compliancePrompt([view], config.baseUrl),
  } as unknown as Record<string, unknown>);
}

/** A whole number from a query or a tool argument, or undefined. */
const whole = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,6}$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 0 ? n : undefined;
};

/** The most apps one page of the list names (an MCP answer stays well under the answer budget). */
export const COMPLIANCE_PAGE_MAX = 200;

/**
 * Every app of the caller's account. `matters` only names each matter's id and level, unless `full`.
 * `limit` and `offset` page the apps; the counts and the prompt cover every app read. Without
 * `limit`, every app is in one answer (the App Catalog page, which marks each row).
 */
export async function readOwnComplianceOp(
  storage: Storage, config: AimeatConfig, caller: RosterCaller,
  opts: { full?: boolean; limit?: unknown; offset?: unknown } = {},
): Promise<AppOpOutcome> {
  // A session from another node has no apps here; its owner field is not a local account.
  if (isForeignPrincipal(caller)) return refuse(403, 'FORBIDDEN', 'Only an account of this node has apps here.');
  const ownerGhii = await rosterBucketOf(storage, config, bareOwner(resolveIdentity(caller, config.nodeId)));
  const { total, read, apps } = await ownAppsCompliance({ storage, config }, ownerGhii, readerOf(caller));
  const unread = apps.filter(a => a.unread?.length);
  const open = apps.filter(a => a.matters.length)
    .sort((a, b) => b.must - a.must || b.should - a.should || a.name.localeCompare(b.name));
  const limit = whole(opts.limit);
  const offset = whole(opts.offset) ?? 0;
  const pageOf = limit === undefined ? open.slice(offset) : open.slice(offset, offset + Math.min(Math.max(limit, 1), COMPLIANCE_PAGE_MAX));
  const next = offset + pageOf.length;
  return done({
    total, read,
    with_required: open.filter(a => a.must > 0).length,
    with_recommended: open.filter(a => a.must === 0).length,
    offset, shown: pageOf.length, next_offset: next < open.length ? next : null,
    apps: pageOf.map(a => opts.full ? a : {
      app: a.app, name: a.name, must: a.must, should: a.should, ...(a.unread ? { unread: a.unread } : {}),
      matters: a.matters.map(m => ({ id: m.id, level: m.level, law: m.law, section: m.section, facts: m.facts })),
    }),
    // Apps the check could not read in full, open matters or not: an app missing from `apps` is clear only when it is not here.
    ...(unread.length ? { unread: unread.slice(0, COMPLIANCE_PAGE_MAX).map(a => ({ app: a.app, name: a.name, parts: a.unread })), unread_total: unread.length } : {}),
    prompt: compliancePrompt([...open, ...unread.filter(a => !a.matters.length)], config.baseUrl),
  });
}
