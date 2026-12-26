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
 *   Only fields that hold an account are read. A text somebody wrote stays as it was written.
 *
 *   Called twice by services/owner: in the erasure's transaction, and after the commit up to a line, for
 *   what another request wrote meanwhile (owner/internal/erasure-sweeps.ts).
 * @structure forgetPersonInTeams
 * @usage const n = await forgetPersonInTeams(storage, config, { name, ghii, emailHash }, pseudonym);
 * @version-history
 *   v1.2.1 — 2026-12-26 — An end date under an address is read by the invitation it was given for (end-day.ts).
 *   v1.2.0 — 2026-12-26 — The end date under the hash of the person's address, and a team whose organism has
 *     another type now (security review portion 80, F-6beec33f7e and F-79ccd60603).
 *   v1.1.0 — 2026-12-24 — The permission to use AI on an organism's material (ai-permission/record.ts).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { renameInAiPermissions } from '../ai-permission/record.js';
import { literacyKey } from './onboarding.js';
import { accountEndKey, addressOfEndKey, dropEndDay, holderOfAddress, holderOfDay } from './end-day.js';
import { readTeamRecordWithVersion, teamOrganisms, updateTeamRecord, type TeamRecord } from './record.js';
import { renameInUses } from './tools-store.js';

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

/** Change the live team record in place: the names, and what would give the person something later. */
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

/** Take the person out of every team's records. Returns how many records changed; throws when one could not. */
export async function forgetPersonInTeams(
  storage: Storage, config: { nodeId: string }, person: Person, pseudonym: string, opts: { line?: string } = {},
): Promise<number> {
  const is = (v: unknown): boolean => typeof v === 'string' && (v === person.name || v === person.ghii || v.endsWith(`#${person.ghii}`));
  const rename = renamer(is, pseudonym, opts.line);
  let changed = 0;
  for await (const { id } of teamOrganisms(storage, 'include')) {
    const read = await readTeamRecordWithVersion(storage, id);
    if (!read) continue;
    const days = await daysByAddress(storage, id, read.team, person);
    const next = structuredClone(read.team);
    forgetInTeam(next, person, days, is, rename);
    if (JSON.stringify(next) !== JSON.stringify(read.team)) {
      if (!await updateTeamRecord(storage, config, id, t => forgetInTeam(t, person, days, is, rename))) throw new Error(`the team record of ${id} kept changing`);
      changed++;
    }
    if (await forgetInOnboarding(storage, read.ownerGaii, id, rename)) changed++;
  }
  return changed + await renameInUses(storage, rename) + await renameInAiPermissions(storage, rename);
}

/** Who went through the team's guide, and who answered the question about AI tools. */
async function forgetInOnboarding(storage: Storage, holder: string, orgId: string, rename: Rename): Promise<boolean> {
  let changed = false;
  await updateRecord<unknown>(storage, holder, literacyKey(orgId), v => v, cur => {
    const next = rename(cur);
    changed = !!cur && JSON.stringify(next) !== JSON.stringify(cur);
    return changed ? next : UNCHANGED;
  }, { tag: 'team-ai-literacy' });
  return changed;
}
