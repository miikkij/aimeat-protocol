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
 *   service (a Microservices Central) or another node, and the data its `elsewhere` table says has
 *   already left (an application's files on a Central, an account in another system) (`outside`).
 *   The erasure does not reach it: this node does not read or delete data there; the plan says so,
 *   so the person deletes it there.
 * @structure ErasureChoice · otherUsersOf · readErasureChoices · receiverName · appsNotHeld · OutsideRow ·
 *   outsideOf · mayReadErasurePlan · erasurePlanOf
 * @usage const plan = await erasurePlanOf({ storage, config }, ownerGhii, choices);
 * @version-history
 *   2027-01-02 — mayReadErasurePlan: one caller test for the route and the MCP tool; an ecosystem app is refused.
 *   2026-12-28 — receiverName: the account a `give` names may be written with this server's id, and an address
 *     of another server stays whole; appsNotHeld: the chosen file names the account has no app of, which the
 *     plan leaves out (security review portion 88).
 *   2026-12-28 — An app a moderator decided against is deleted with the account also when its owner chose
 *     somebody to give it to (security review portion 85, D-3).
 *   2026-12-27 — One choice for every app (`apps: "delete"`), and an app a moderator decided against is deleted when nobody chose (consumer accounts phase 5).
 *   v1.3.2 — 2026-12-23 — Comments: the node does not read or delete data outside it; it is not true that it never contacts a Central.
 *   v1.3.1 — 2026-12-17 — The app's grants are counted with storage listAppGrantsForApp instead of a read
 *     of every grant of the node (security review portion 24, F-09ff51d90a).
 *   v1.3.0 — 2026-12-16 — `outside` also names the map's `elsewhere` rows whose data has already left
 *     this server, with who decides there and what deleting does
 *     (wish-tilin-poiston-suunnitelma-kertoo-my-s-tietokartan-elsewhere-).
 *   v1.2.0 — 2026-12-15 — `outside`: the data map's rows on an outside service or another node
 *     (wish-msc-n-kyy-aimeatissa-tietokarttarivi-sovellussivun-osio-ja-l).
 *   v1.1.0 — 2026-12-08 — An organism's app is never deleted or left to the operator: it goes to the
 *     organism's interim holder (`will: 'organism'`), in custody too (app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { AppIdentityRow } from '../../../storage/types/app-identity.js';
import type { CallerContext } from '../../caller-context.js';
import { isPersonOrTheirAgent } from '../../app-rights/organism-gate.js';
import { listAppRecords } from '../../app-record/record-keys.js';
import { NS_MEMBER } from '../../app-members/members.js';
import { queryUsageRollupLive, dayNDaysAgo } from '../../usage/usage-read.js';
import { interimHolderOf } from '../organism-binding/hooks.js';
import { readAppDataMap } from '../../data-map/data-map-store.js';
import type { DataMap } from '../../data-map-record/data-map-types.js';
import { appDataMapId } from '../../app-record/app-ref.js';
import { standingDecision } from '../../moderation/standing.js';
import { readAccountName } from '../../../utils/login-identifier.js';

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
  const grants = (await storage.listAppGrantsForApp(ref)).filter(g => g.gaii !== app.ownerGhii).length;
  const members = (await listAppRecords(storage, NS_MEMBER, 'appmember.', ref)).items.length;
  const parties = await storage.countAppParties(ref);
  return { signedInOpens, grants, members, parties, any: signedInOpens + grants + members + parties > 0 };
}

/** The choice for every app that has none of its own. No app has this name. */
export const EVERY_APP = '*';

/** The `apps` field of an erasure request, read: per file name, one choice. A malformed entry is a refusal. */
export function readErasureChoices(raw: unknown): Record<string, ErasureChoice> | string {
  if (raw === undefined || raw === null) return {};
  // One word for every app: what the operator says who removes an account for its content.
  if (raw === 'delete' || raw === 'operator') return { [EVERY_APP]: raw };
  if (typeof raw !== 'object' || Array.isArray(raw)) return 'apps is an object: { "<file name>": "delete" | "operator" | { "give": "<account>" } }.';
  const out: Record<string, ErasureChoice> = {};
  for (const [file, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === 'delete' || v === 'operator') out[file] = v;
    else if (v && typeof v === 'object' && typeof (v as { give?: unknown }).give === 'string' && (v as { give: string }).give.trim()) out[file] = { give: (v as { give: string }).give.trim() };
    else return `apps["${file}"] is "delete", "operator" or { "give": "<account>" }.`;
  }
  return out;
}

/**
 * The account name a `give` names on this server: `bob` for `bob` and `bob@<this node>`. An address of
 * another server and an email address stay as they were written, and no account here has such a name.
 */
export function receiverName(give: string, nodeId: string): string {
  const { name, remoteNode } = readAccountName(give, nodeId);
  return remoteNode ? give : name;
}

/** The file names a choice was made for that are no app of this account. The plan has no row for them. */
export async function appsNotHeld(storage: Storage, ownerGhii: string, choices: Record<string, ErasureChoice>): Promise<string[]> {
  const out: string[] = [];
  for (const file of Object.keys(choices)) {
    if (file !== EVERY_APP && !(await storage.getAppIdentityByApp(ownerGhii, file))) out.push(file);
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
   * Microservices Central, or another node) or has already sent out (an application's files on a
   * Central). The erasure does not reach it; the person or their AI deletes it there. Absent when the
   * map names none.
   */
  outside?: OutsideRow[];
}

/** One family of data an app keeps outside this server, as its data map states it. */
export interface OutsideRow {
  what: string;
  /** What the data holds; empty for an `elsewhere` row, which the map does not describe that way. */
  holds: string;
  /**
   * `external-service` and `another-node`: a row of the map's `held` table. `elsewhere`: a row of its
   * `elsewhere` table whose data has already left this server (an application's files on a
   * Microservices Central, an account in another system).
   */
  where: 'external-service' | 'another-node' | 'elsewhere';
  /** The address the map gives (`whereExactly`, or an `elsewhere` row's `where`), empty when it gives none. */
  at: string;
  /** With `elsewhere`: who decides about it there, as the map says. */
  controlled_by?: string;
  /** With `elsewhere`: what deleting this side does, as the map says. */
  deletion?: string;
}

const OUTSIDE_LOCATIONS: ReadonlySet<string> = new Set(['external-service', 'another-node']);
/** The `elsewhere` statuses whose data is outside this server; a work in progress or a copy is not. */
const OUTSIDE_STATUSES: ReadonlySet<string> = new Set(['already-left', 'account-in-a-foreign-system']);

/** The rows of an app's data map whose data is outside this server, where this node does not read or delete. */
export function outsideOf(map: DataMap | null): OutsideRow[] {
  if (!map) return [];
  // A map's rows are stored as the writer sent them, so every field is read as text or left empty:
  // a malformed row must never stop the plan, which the account erasure itself reads.
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  const held: OutsideRow[] = (Array.isArray(map.held) ? map.held : [])
    .filter(r => !!r && typeof r === 'object' && OUTSIDE_LOCATIONS.has(text(r.where)))
    .map(r => ({ what: text(r.what), holds: text(r.holds), where: r.where as OutsideRow['where'], at: text(r.whereExactly) }));
  const elsewhere: OutsideRow[] = (Array.isArray(map.elsewhere) ? map.elsewhere : [])
    .filter(r => !!r && typeof r === 'object' && OUTSIDE_STATUSES.has(text(r.status)))
    .map(r => ({ what: text(r.what), holds: '', where: 'elsewhere' as const, at: text(r.where), controlled_by: text(r.controlledBy), deletion: text(r.deletion) }));
  return [...held, ...elsewhere];
}

/** Who reads an account's erasure plan: the person, or their agent holding memory:read. The route and the MCP tool ask it. */
export const mayReadErasurePlan = (caller: CallerContext): boolean =>
  isPersonOrTheirAgent(caller) && (caller.inPerson || caller.has('memory:read'));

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
      // An app the node decided against goes to nobody but the operator: it does not go on in another name,
      // also when its owner chose somebody to give it to.
      const picked = choices[app.filename] ?? choices[EVERY_APP];
      const decidedAgainst = picked === 'delete' || picked === 'operator' ? null : await standingDecision(deps.storage, deps.config, 'app', `${app.ownerName}/${app.filename}`);
      const chosen = decidedAgainst ? undefined : picked;
      if (chosen === 'delete' || chosen === 'operator') {
        out.push({ app_id: app.appId, filename: app.filename, will: chosen, chosen: true, other_users: other, ...extra, why: 'You chose it.' });
      } else if (chosen && typeof chosen === 'object') {
        const to = receiverName(chosen.give, deps.config.nodeId);
        out.push({ app_id: app.appId, filename: app.filename, will: 'give', give_to: to, chosen: true, other_users: other, ...extra, why: `You chose to give it to ${to}; the operator holds it until they accept.` });
      } else if (decidedAgainst) {
        out.push({ app_id: app.appId, filename: app.filename, will: 'delete', chosen: false, other_users: other, ...extra, why: 'A moderator of this node decided against it, so it is deleted with the account.' });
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
