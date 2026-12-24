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
 *   work, an end date, and the weekly message sent in their name.
 *
 *   Only fields that hold an account are read. A text somebody wrote stays as it was written.
 *
 *   Called twice by services/owner: in the erasure's transaction, and after the commit up to a line, for
 *   what another request wrote meanwhile (owner/erasure-sweeps.ts).
 * @structure forgetPersonInTeams
 * @usage const n = await forgetPersonInTeams(storage, config, { name, ghii }, pseudonym);
 * @version-history
 *   v1.1.0 — 2026-12-24 — The permission to use AI on an organism's material (ai-permission/record.ts).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { renameInAiPermissions } from '../ai-permission/record.js';
import { literacyKey } from './onboarding.js';
import { readTeamRecordWithVersion, TEAM_ORGANISM_TYPES, updateTeamRecord, type TeamRecord } from './record.js';
import { renameInUses } from './tools-store.js';

const PAGE = 200;
/** The fields of these records whose value is an account or its principal. */
const ACCOUNT_FIELDS = new Set(['by', 'who', 'createdBy', 'account', 'agent']);

type Person = { name: string; ghii: string };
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
function forgetInTeam(team: TeamRecord, person: Person, is: (v: unknown) => boolean, rename: Rename): void {
  const weekly = team.startWeekly;
  team.leadsPending = team.leadsPending.filter(p => !is(p.who));
  Object.assign(team, rename(team));
  if (weekly && team.startWeekly?.by !== weekly.by) delete team.startWeekly;
  if (team.intake) team.intake.receivers = team.intake.receivers.filter(r => !is(r));
  const key = `account:${person.name}`;
  if (team.until) delete team.until[key];
  if (team.noticed) { delete team.noticed[key]; delete team.noticed[`last-lead:${key}`]; }
}

/** Take the person out of every team's records. Returns how many records changed; throws when one could not. */
export async function forgetPersonInTeams(
  storage: Storage, config: { nodeId: string }, person: Person, pseudonym: string, opts: { line?: string } = {},
): Promise<number> {
  const is = (v: unknown): boolean => typeof v === 'string' && (v === person.name || v === person.ghii || v.endsWith(`#${person.ghii}`));
  const rename = renamer(is, pseudonym, opts.line);
  let changed = 0;
  for (const type of TEAM_ORGANISM_TYPES) {
    for (let page = 1; ; page++) {
      const list = await storage.listOrganisms({ type, archived: 'include', page, perPage: PAGE });
      for (const { id } of list) {
        const read = await readTeamRecordWithVersion(storage, id);
        if (!read) continue;
        const next = structuredClone(read.team);
        forgetInTeam(next, person, is, rename);
        if (JSON.stringify(next) !== JSON.stringify(read.team)) {
          if (!await updateTeamRecord(storage, config, id, t => forgetInTeam(t, person, is, rename))) throw new Error(`the team record of ${id} kept changing`);
          changed++;
        }
        if (await forgetInOnboarding(storage, read.ownerGaii, id, rename)) changed++;
      }
      if (list.length < PAGE) break;
    }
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
