/**
 * @file src/services/app/transfer/erasure-plan.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What happens to each app of an account that is erased (app space spec §10, §21.1;
 *   plan Development doc-mxf06bhe66q5 §2). The person chooses per app: delete it, leave it to the
 *   operator, or give it to a named account. With no choice, an app with no other users is deleted and
 *   an app with users is left to the operator.
 *
 *   OTHER USERS (spec §21.1, LOCKED 2026-12-08): someone other than the owner, signed in, opened the
 *   app in the last 90 days (the usage ledger's `call.app.visitor` cut), or holds a live grant, a
 *   roster membership or a registration (a party) in it. An open with no account is no evidence: a
 *   crawler opens almost every app.
 *
 *   OUTSIDE THIS SERVER: each row names, from the app's own data map, the data it keeps on an outside
 *   service (a Microservices Central) or another node (`outside`). The erasure does not reach it and
 *   this node never connects there; the plan says so, so the person deletes it there.
 * @structure ErasureChoice · otherUsersOf · OutsideRow · outsideOf · erasurePlanOf · readErasureChoices
 * @usage const plan = await erasurePlanOf({ storage, config }, ownerGhii, choices);
 * @version-history
 *   v1.2.0 — 2026-12-15 — `outside`: the data map's rows on an outside service or another node
 *     (wish-msc-n-kyy-aimeatissa-tietokarttarivi-sovellussivun-osio-ja-l).
 *   v1.1.0 — 2026-12-08 — An organism's app is never deleted or left to the operator: it goes to the
 *     organism's interim holder (`will: 'organism'`), in custody too (app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { AppIdentityRow } from '../../../storage/types/app-identity.js';
import { equalAppId } from '../record-keys.js';
import { listAppRecords } from '../record-keys.js';
import { NS_MEMBER } from '../members.js';
import { queryUsageRollupLive, dayNDaysAgo } from '../../usage/usage-read.js';
import { interimHolderOf } from '../organism-binding/hooks.js';
import { readAppDataMap } from '../../data-map/data-map-store.js';
import type { DataMap } from '../../data-map/data-map-types.js';
import { appDataMapId } from '../app-ref.js';

/** One app's choice: delete it, leave it to the operator, or give it to a named account. */
export type ErasureChoice = 'delete' | 'operator' | { give: string };

export interface OtherUsers {
  signedInOpens: number;
  grants: number;
  members: number;
  parties: number;
  any: boolean;
}

const OTHER_USERS_DAYS = 90;

/** Whether anyone but the owner uses the app, and by which evidence. */
export async function otherUsersOf(storage: Storage, app: AppIdentityRow): Promise<OtherUsers> {
  const ref = `${app.ownerName}/${app.filename}`;
  const rows = await queryUsageRollupLive(storage, {
    cut: 'call.app.visitor', grain: 'day', from: dayNDaysAgo(OTHER_USERS_DAYS), to: dayNDaysAgo(0), appId: ref, limit: 50_000,
  }, 'call');
  const signedInOpens = rows.filter(r => r.surface === 'app' && r.ownerGhii && r.ownerGhii !== app.ownerGhii).reduce((n, r) => n + r.calls, 0);
  const grants = (await storage.listAppGrants()).filter(g => !g.revoked && equalAppId(g.app, ref) && g.gaii !== app.ownerGhii).length;
  const members = (await listAppRecords(storage, NS_MEMBER, 'appmember.', ref)).items.length;
  const parties = await storage.countAppParties(ref);
  return { signedInOpens, grants, members, parties, any: signedInOpens + grants + members + parties > 0 };
}

/** The `apps` field of an erasure request, read: per file name, one choice. A malformed entry is a refusal. */
export function readErasureChoices(raw: unknown): Record<string, ErasureChoice> | string {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return 'apps is an object: { "<file name>": "delete" | "operator" | { "give": "<account>" } }.';
  const out: Record<string, ErasureChoice> = {};
  for (const [file, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === 'delete' || v === 'operator') out[file] = v;
    else if (v && typeof v === 'object' && typeof (v as { give?: unknown }).give === 'string' && (v as { give: string }).give.trim()) out[file] = { give: (v as { give: string }).give.trim() };
    else return `apps["${file}"] is "delete", "operator" or { "give": "<account>" }.`;
  }
  return out;
}

export interface ErasurePlanRow {
  app_id: string;
  filename: string;
  /**
   * What will happen: the person's choice, or the default the evidence gives. `organism`: the app
   * belongs to an organism and goes to the one who holds it until the organism names a new
   * responsible person; no choice of the person changes that (spec §19, rule 1).
   */
  will: 'delete' | 'operator' | 'give' | 'organism';
  give_to?: string;
  /** With `organism`: the organism, and the account that holds the app. */
  organism?: { id: string; name: string; holder: string };
  /** Whether the person chose it; false is the default. */
  chosen: boolean;
  other_users: OtherUsers;
  why: string;
  /**
   * The data the app's own data map says it keeps outside this server (an outside service such as a
   * Microservices Central, or another node). The erasure does not reach it; the person or their AI
   * deletes it there. Absent when the map names none.
   */
  outside?: OutsideRow[];
}

/** One family of data an app keeps outside this server, as its data map states it. */
export interface OutsideRow {
  what: string;
  holds: string;
  where: 'external-service' | 'another-node';
  /** The address the map gives (`whereExactly`), empty when it gives none. */
  at: string;
}

const OUTSIDE_LOCATIONS: ReadonlySet<string> = new Set(['external-service', 'another-node']);

/** The rows of an app's data map whose data is outside this server. This node never connects there. */
export function outsideOf(map: DataMap | null): OutsideRow[] {
  if (!map || !Array.isArray(map.held)) return [];
  // A map's rows are stored as the writer sent them, so every field is read as text or left empty:
  // a malformed row must never stop the plan, which the account erasure itself reads.
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  return map.held
    .filter(r => !!r && typeof r === 'object' && OUTSIDE_LOCATIONS.has(text(r.where)))
    .map(r => ({ what: text(r.what), holds: text(r.holds), where: r.where as OutsideRow['where'], at: text(r.whereExactly) }));
}

/** Per app of the account, what its erasure will do, and why. Read by the plan route and by the erasure itself. */
export async function erasurePlanOf(
  deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, choices: Record<string, ErasureChoice> = {},
): Promise<ErasurePlanRow[]> {
  const out: ErasurePlanRow[] = [];
  for (let after: string | undefined; ;) {
    const ids = await deps.storage.listAppIdsOfOwner(ownerGhii, { limit: 200, ...(after ? { after } : {}) });
    for (const id of ids) {
      const app = await deps.storage.getAppIdentity(id);
      if (!app || app.custody === 'operator') continue;
      const other = await otherUsersOf(deps.storage, app);
      const outside = outsideOf(await readAppDataMap(deps.storage, app.ownerGhii, appDataMapId(app.filename)));
      const extra = outside.length ? { outside } : {};
      const organism = app.organismId ? await deps.storage.getOrganism(app.organismId) : null;
      const holder = organism ? await interimHolderOf(deps, organism, app.filename, app.ownerName) : null;
      if (organism && holder) {
        const name = organism.name || organism.id;
        out.push({
          app_id: app.appId, filename: app.filename, will: 'organism', organism: { id: organism.id, name, holder: holder.ownerName },
          chosen: false, other_users: other, ...extra,
          why: `The app belongs to the organism ${name}. It goes to ${holder.ownerName}, who holds it until the organism names a new responsible person; it is not deleted with your account.`,
        });
        continue;
      }
      if (app.custody) continue;
      const chosen = choices[app.filename];
      if (chosen === 'delete' || chosen === 'operator') {
        out.push({ app_id: app.appId, filename: app.filename, will: chosen, chosen: true, other_users: other, ...extra, why: 'You chose it.' });
      } else if (chosen && typeof chosen === 'object') {
        out.push({ app_id: app.appId, filename: app.filename, will: 'give', give_to: chosen.give, chosen: true, other_users: other, ...extra, why: `You chose to give it to ${chosen.give}; the operator holds it until they accept.` });
      } else if (other.any) {
        out.push({ app_id: app.appId, filename: app.filename, will: 'operator', chosen: false, other_users: other, ...extra, why: 'Other people use it, so with no choice it goes to the operator, who gives it to someone.' });
      } else {
        out.push({ app_id: app.appId, filename: app.filename, will: 'delete', chosen: false, other_users: other, ...extra, why: 'Nobody else uses it, so with no choice it is deleted with your account.' });
      }
    }
    if (ids.length < 200) break;
    after = ids[ids.length - 1];
  }
  return out;
}
