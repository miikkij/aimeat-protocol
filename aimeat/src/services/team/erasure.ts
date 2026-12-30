/**
 * @file src/services/team/erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an account in the records a team keeps: the team record (who asked,
 *   answered, sent, took and returned work, who receives it, the end date of a membership), the
 *   onboarding record, the apps the team uses, and the permission to use AI on an organism's material. The team's records stay with what was done and when.
 *   A name in them takes the erasure's pseudonym, because an account name is free for reuse after an
 *   erasure and the next holder would be shown as the one who decided.
 *
 *   What gives the person something later goes away: a pending lead, a place among the receivers of
 *   work, an end date, and the weekly message sent in their name. An end date kept under the hash of
 *   their address goes too, unless an invitation to that address is open: who accepts it needs the day.
 *
 *   The work itself too: an item, a decision or a waiting matter that another member wrote says whose it is
 *   (`owner`, `by`, `for`, `shared_by`), and the next holder of the name would have it. Such a record
 *   keeps its time and takes the next version, so an edit made beside it is not lost, and a decision on its content risk marks stays with it.
 *
 *   Only fields that hold an account are read. A name inside a text (a title, a note, a reason) stays as it is,
 *   because that text is content that another person wrote, and the erasure changes no one else's words. In the work
 *   records a member may have typed the name another way (`Alice`), which the team reads as the account
 *   (matters-read.ts sameAccount): that counts only where the person was a member, because elsewhere it can
 *   be somebody else's name.
 *
 *   A record in the deleted-memory bin, an archived one and every kept earlier version follow the same rule,
 *   because each can be brought back. The record stays in the bin and ends there when it would have ended, and
 *   an archived team stays archived. Every copy of the team record is rewritten: a copy that an admin holds
 *   decides nothing now, and it can count when that admin becomes a lead.
 *
 *   Called twice by services/owner: in the erasure's transaction, and after the commit up to a line, for
 *   what another request wrote meanwhile (owner/internal/erasure-sweeps.ts).
 * @structure forgetPersonInTeams
 * @usage const n = await forgetPersonInTeams(storage, config, { name, ghii, emailHash }, pseudonym);
 * @version-history
 *   v1.7.0 — 2026-12-30 — A team whose records fail leaves the other teams to be done; what failed is thrown at
 *     the end (security review portion 98).
 *   v1.6.0 — 2026-12-28 — The log rows of the AI results this person approved stay, under the pseudonym
 *     (security review portion 88).
 *   v1.5.0 — 2026-12-27 — An archived team too, and every stored copy of a team record and an onboarding record,
 *     each rewritten where it is with its time kept (security review portion 80).
 *   v1.4.0 — 2026-12-27 — The records in the bin, a deleted team record and onboarding record included, and every
 *     kept version, also past the newest 200 (security review portion 80).
 *   v1.3.0 — 2026-12-26 — The work records of the team that others wrote, and their earlier versions
 *     (security review portion 80).
 *   v1.2.1 — 2026-12-26 — An end date under an address is read by the invitation it was given for (end-day.ts).
 *   v1.2.0 — 2026-12-26 — The end date under the hash of the person's address, and a team whose organism has
 *     another type now (security review portion 80, F-6beec33f7e and F-79ccd60603).
 *   v1.1.0 — 2026-12-24 — The permission to use AI on an organism's material (ai-permission-record/record.ts).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { deletedMemoryPages, memoryVersionPages } from '../../storage/memory-pages.js';
import type { AimeatConfig } from '../../config.js';
import { TEAM_WS, teamKitFor, teamTypeOf } from '../../data/team-kit.js';
import { logger } from '../../utils/logger.js';
import { renameInAiPermissions } from '../ai-permission-record/record.js';
import { APPROVED_RESULT_LABEL } from '../classification/audit.js';
import type { NodeWrite } from '../content/risk-node-write.js';
import { keepDecisions, rewriteBinnedRow, rewriteRowOnVersion } from '../workspace/row-rewrite.js';
import { literacyKey } from './onboarding.js';
import { accountEndKey, addressOfEndKey, dropEndDay, holderOfAddress, holderOfDay } from './end-day.js';
import { sameAccount } from './internal/matters-read.js';
import { asTeam, readTeamRecordWithVersion, teamOrganisms, teamRecordKey, type TeamRecord } from '../team-record/record.js';
import { renameInUses } from '../team-record/tools-store.js';

/** The fields of these records whose value is an account or its principal. */
const ACCOUNT_FIELDS = new Set(['by', 'who', 'createdBy', 'account', 'agent']);

/** `emailHash`: the hash of the address the account holds. Left out after the commit, when the address is free. */
type Person = { name: string; ghii: string; emailHash?: string | null };
type Rename = <T>(value: T) => T;

/** The value with the person's name replaced where a field holds it. An entry dated after `line` is left. */
function renamer(is: (v: unknown) => boolean, pseudonym: string, line?: string): Rename {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    const at = (v as { at?: unknown }).at;
    const later = !!line && typeof at === 'string' && at > line;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, !later && ACCOUNT_FIELDS.has(k) && is(x) ? pseudonym : walk(x)]));
  };
  return value => walk(value) as typeof value;
}

/** Change a team record in place: the names, and what would give the person something later. */
function forgetInTeam(team: TeamRecord, person: Person, days: string[], is: (v: unknown) => boolean, rename: Rename): void {
  const weekly = team.startWeekly;
  team.leadsPending = team.leadsPending.filter(p => !is(p.who));
  Object.assign(team, rename(team));
  if (weekly && team.startWeekly?.by !== weekly.by) delete team.startWeekly;
  if (team.intake) team.intake.receivers = team.intake.receivers.filter(r => !is(r));
  for (const key of [accountEndKey(person.name), ...days]) dropEndDay(team, key);
}

/** The entries under an address that are the person's: their own address, or the one they were invited by. */
async function daysByAddress(storage: Storage, organismId: string, team: TeamRecord, person: Person): Promise<string[]> {
  const keys = new Set([...Object.keys(team.until ?? {}), ...Object.keys(team.noticed ?? {}).map(k => k.replace(/^(last-lead|not-found):/, ''))]);
  const out: string[] = [];
  for (const key of keys) {
    const hash = addressOfEndKey(key);
    if (!hash) continue;
    const day = await holderOfDay(storage, organismId, team, key);
    if (day.state === 'invited') continue;
    const who = day.state === 'account' ? day : await holderOfAddress(storage, organismId, hash);
    if (who.state === 'account' ? who.account === person.name : hash === person.emailHash && who.state !== 'invited') out.push(key);
  }
  return out;
}

/**
 * `line`: only what was written up to this time. `memberOf`: the organisms the person was a member of,
 * known before the memberships go. `config`: the node's whole configuration, with which a decision on a
 * record's content risk marks goes along.
 */
interface ForgetOpts { line?: string; memberOf?: ReadonlySet<string>; config?: AimeatConfig }

/** Take the person out of every team's records. Returns how many records changed; throws when one could not. */
export async function forgetPersonInTeams(
  storage: Storage, config: { nodeId: string }, person: Person, pseudonym: string, opts: ForgetOpts = {},
): Promise<number> {
  const is = (v: unknown): boolean => typeof v === 'string' && (v === person.name || v === person.ghii || v.endsWith(`#${person.ghii}`));
  const rename = renamer(is, pseudonym, opts.line);
  const work = (id: string, team: TeamRecord): Promise<number> => {
    const names = opts.memberOf?.has(id) ? (v: unknown) => is(v) || sameAccount(v, person.name) : is;
    return forgetInWork(storage, workSpacesOf(id, team), names, pseudonym, opts);
  };
  const live = new Set<string>();
  let changed = 0;
  // One stored copy of a team record or an onboarding record, live, archived or in the bin. Answers the team it holds.
  const forgetCopy = async (rec: MemoryRecord, rewrite: typeof rewriteRowOnVersion): Promise<TeamRecord | null> => {
    const id = rec.key.split('.')[1] ?? '';
    const team = rec.key === teamRecordKey(id) ? asTeam(rec.value) : null;
    if (!team && rec.key !== literacyKey(id)) return null;
    const days = team ? await daysByAddress(storage, id, team, person) : [];
    const patchOf = (cur: MemoryRecord): { value: unknown } | null => {
      const before = team ? asTeam(cur.value) : cur.value;
      const next = team && before ? structuredClone(before as TeamRecord) : rename(before);
      if (team && next) forgetInTeam(next as TeamRecord, person, days, is, rename);
      if (JSON.stringify(next) !== JSON.stringify(before)) return { value: next };
      // The reader leaves out an entry it cannot read, and such an entry may still name the person.
      return team && next && JSON.stringify(rename(cur.value)) !== JSON.stringify(cur.value) ? { value: next } : null;
    };
    if (patchOf(rec)) {
      if (await rewrite(storage, rec, patchOf, [])) changed++;
      else await mustBeDone(storage, rec, patchOf);
    }
    return team;
  };
  // One team that fails leaves the others to be done. What failed is thrown at the end.
  const failures: { id: string; err: unknown }[] = [];
  const attempt = async (id: string, run: () => Promise<void>): Promise<void> => {
    try { await run(); }
    catch (err) { failures.push({ id, err }); logger.debug('team-erasure: one team could not be done', { orgId: id, error: String(err) }); }
  };
  let extra = 0;
  try {
    for await (const { id } of teamOrganisms(storage, 'include')) {
      for (const rec of await storage.getMemoryByKeysAnyOwner([teamRecordKey(id), literacyKey(id)])) {
        await attempt(id, async () => { await forgetCopy(rec, rewriteRowOnVersion); });
      }
      await attempt(id, async () => {
        const read = await readTeamRecordWithVersion(storage, id, { archived: true });
        if (!read) return;
        live.add(id);
        changed += await work(id, read.team);
      });
    }
    // A team record in the bin comes back with a restore, and its team with it: the work of a team that has no
    // other record is read by it.
    for await (const page of deletedMemoryPages(storage, { prefix: 'organism.' }, WORK_PAGE)) {
      for (const rec of page) {
        const id = rec.key.split('.')[1] ?? '';
        await attempt(id, async () => {
          const team = await forgetCopy(rec, rewriteBinnedRow);
          if (team && !live.has(id)) changed += await work(id, team);
        });
      }
    }
    // The log of what an AI wrote and this person approved is the organism's, as the records above are.
    extra = await storage.renameClassificationAuditOwner({ ownerGaii: person.ghii, label: APPROVED_RESULT_LABEL, to: pseudonym, before: opts.line });
    extra += await renameInUses(storage, rename) + await renameInAiPermissions(storage, rename);
  } catch (err) {
    // In a transaction a failed statement ends every later one, so the first failure is the one to name.
    if (!failures.length) throw err;
  }
  if (failures.length) {
    const [first] = failures;
    logger.warn('team-erasure: the person is still named in the records of some teams', { teams: new Set(failures.map(f => f.id)).size, orgId: first.id, error: String(first.err) });
    throw first.err;
  }
  return changed + extra;
}

/** A rewrite that did not happen: right when the record is gone or needs it no more, a failure otherwise. */
async function mustBeDone(storage: Storage, rec: MemoryRecord, patchOf: (cur: MemoryRecord) => unknown): Promise<void> {
  const now = await storage.getMemory(rec.ownerGaii, rec.key);
  if (now && patchOf(now)) throw new Error(`the record ${rec.key} kept changing`);
}

/** The fields of a team's work records that say whose something is (data/team-kit.ts). */
const HOLDER_FIELDS = ['owner', 'by', 'for', 'shared_by'] as const;
const WORK_PAGE = 200;

/** The key prefix of each record space the team's setup made whose records have such a field. */
function workSpacesOf(orgId: string, team: TeamRecord): string[] {
  const kit = teamKitFor(teamTypeOf(team.teamType)).workspaces;
  return (['shared', 'decisions', 'waiting'] as const).flatMap(place => kit[TEAM_WS[place]].spaces
    .filter(s => HOLDER_FIELDS.some(f => f in ((s.schema as { properties?: object } | undefined)?.properties ?? {})))
    .map(s => `organism.${orgId}.w.${team.workspaces[place]}.${s.namespace}.`));
}

/**
 * The person's name in the work records under these prefixes, whoever wrote them, in the bin too: each is
 * written on the version it was read at, and read again when another write came first. Every kept version
 * of a record follows. Answers how many records changed.
 */
async function forgetInWork(storage: Storage, prefixes: string[], names: (v: unknown) => boolean, pseudonym: string, opts: ForgetOpts): Promise<number> {
  const { line } = opts;
  const renamed = (value: unknown): Record<string, unknown> | null => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const v = value as Record<string, unknown>;
    const held = HOLDER_FIELDS.filter(f => names(v[f]));
    return held.length ? { ...v, ...Object.fromEntries(held.map(f => [f, pseudonym])) } : null;
  };
  // A record written after the line may name the next holder of the name.
  const patchOf = (cur: { value: unknown; updatedAt: string }) => {
    const value = line && cur.updatedAt > line ? null : renamed(cur.value);
    return value ? { value } : null;
  };
  const writes: NodeWrite[] = [];
  let changed = 0;
  const forget = async (rec: MemoryRecord, rewrite: typeof rewriteRowOnVersion): Promise<void> => {
    if (patchOf(rec)) {
      if (await rewrite(storage, rec, patchOf, writes)) changed++;
      else await mustBeDone(storage, rec, patchOf);
    }
    if (!rec.trackable) return;
    for await (const versions of memoryVersionPages(storage, rec.ownerGaii, rec.key, WORK_PAGE)) {
      for (const h of versions) {
        const value = line && h.recordedAt > line ? null : renamed(h.value);
        if (value) await storage.setMemoryHistoryValue(rec.ownerGaii, rec.key, h.version, value, h.actor ?? null);
      }
    }
  };
  const decided = async (): Promise<void> => { if (opts.config) await keepDecisions({ storage, config: opts.config }, writes, true); };
  for (const prefix of prefixes) {
    for (let after: { key: string; ownerGaii: string } | undefined; ;) {
      const { items } = await storage.listAllMemory({ prefix, limit: WORK_PAGE, after, archived: 'include' });
      for (const rec of items) await forget(rec, rewriteRowOnVersion);
      await decided();
      if (items.length < WORK_PAGE) break;
      after = items.at(-1);
    }
    // After the live records, so one that is deleted meanwhile is met here.
    for await (const items of deletedMemoryPages(storage, { prefix }, WORK_PAGE)) {
      for (const rec of items) await forget(rec, rewriteBinnedRow);
      await decided();
    }
  }
  return changed;
}
