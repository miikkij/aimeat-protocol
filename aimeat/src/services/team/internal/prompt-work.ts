/**
 * @file src/services/team/internal/prompt-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The work between teams that waits for the person, as lines of the prompt they copy into an AI
 *   without a connection (prompt.ts): work another team sent that they receive, and their own work that came
 *   back. The selection is the one Home and aimeat_team_waiting use (handover-view.ts waitingWork). A line
 *   has the title, the other team, and the missing terms or the reason; the text of the work stays on the
 *   team's page, and so do taking, returning and correcting.
 *
 *   INCOMING WORK IS THE SENDING TEAM'S MATERIAL until somebody takes it, so that team's permission to use
 *   AI is asked too (ai-permission/in-short.ts). The prompt names the programs its own team allows; when the
 *   sending team does not allow every one of those, the line says that work waits and nothing of the work.
 *   The reason for a return is the receiving team's own words, so it is held to that team's permission.
 * @structure workLinesFor
 * @usage const lines = await workLinesFor(deps, caller, orgId, { lang, programs: rule.programs });
 * @version-history
 *   v1.0.2 — 2026-12-26 — The same for a work held for its content risk marks (F-1f3b1d6eb0).
 *   v1.0.1 — 2026-12-26 — A work whose label hides it from AI is said to wait, without its words
 *     (security review portion 80, F-1f3b1d6eb0).
 *   v1.0.0 — 2026-12-26 — Initial (wish-toiselta-tiimilt-tullut-ty-n-kyy-kopioitavassa-tiimikehottee).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { TeamLang } from '../../../data/team-kit.js';
import type { CallerContext } from '../../caller-context.js';
import { chatRule, type ChatRule } from '../../ai-permission/in-short.js';
import { namesProgram } from '../../ai-permission-record/record.js';
import { readerFor } from '../../classification/reader.js';
import { missingIn, waitingWork } from '../handover-view.js';
import { sentItem, teamHandoverPath, workOf } from '../handovers.js';
import { forAiOf, identityOf, mayReadPlace, type TeamMatter } from './matters-read.js';
import { oneLine, teamDisplayName } from '../../team-record/record.js';

const WORDS: Record<TeamLang, { sent: (team: string) => string; returned: (team: string) => string; missing: string; reason: string; onPage: string; untitled: string; page: (url: string) => string }> = {
  fi: {
    sent: team => `Tiimi "${team}" lähetti työn, ja se odottaa, että otan sen hoidettavaksi tai palautan sen`,
    returned: team => `Tiimi "${team}" palautti työni korjattavaksi`,
    missing: 'puuttuu', reason: 'syy', onPage: 'luen sen tiimin sivulta', untitled: 'otsikko ei ole tässä, avaan työn tiimin sivulla',
    page: url => `Otan työn hoidettavaksi, palautan sen tai korjaan sen tiimin sivulla: ${url}`,
  },
  en: {
    sent: team => `The team "${team}" sent work that I take or return`,
    returned: team => `The team "${team}" returned my work, which I correct and send again`,
    missing: 'missing', reason: 'reason', onPage: 'I read it on the team\'s page', untitled: 'its title is not here, I open it on the team\'s page',
    page: url => `I take, return and correct work on the team's page: ${url}`,
  },
  es: {
    sent: team => `El equipo "${team}" envió un trabajo y espera que me ocupe de él o lo devuelva`,
    returned: team => `El equipo "${team}" me devolvió un trabajo para corregirlo`,
    missing: 'falta', reason: 'motivo', onPage: 'lo leo en la página del equipo', untitled: 'el título no está aquí, abro el trabajo en la página del equipo',
    page: url => `Me ocupo de un trabajo, lo devuelvo o lo corrijo en la página del equipo: ${url}`,
  },
};

/** Another team wrote these words: on one line they cannot start a heading or a line of their own. */
const line = (v: unknown) => oneLine(v, Infinity);

/** Whether every program this prompt may be pasted into may have the other team's material as well. */
const allows = (theirs: ChatRule, programs: readonly string[] | null) =>
  !theirs.refused && (!theirs.programs || (!!programs && programs.every(p => namesProgram(theirs.programs!, p))));

/**
 * The lines, the oldest work first, and the sentence that says where the person acts on them. `programs`: what
 * the prompt itself is limited to, null for any. The caller has settled that the prompt may be made.
 */
export async function workLinesFor(
  deps: { storage: Storage; config: AimeatConfig }, caller: CallerContext, orgId: string, prompt: { lang: TeamLang; programs: readonly string[] | null },
): Promise<{ rows: string[]; page: string | null }> {
  const { storage, config } = deps;
  const w = WORDS[prompt.lang];
  const reader = readerFor(deps, caller.auth);
  const locale = (await storage.getGHIIByOwner(caller.owner))?.locale ?? null;
  const rules = new Map<string, Promise<ChatRule>>();
  const mayQuote = async (other: string, ws: string) => {
    if (!rules.has(other)) rules.set(other, chatRule(storage, config, other, [ws]));
    return allows(await rules.get(other)!, prompt.programs);
  };
  const rows: string[] = [];
  for (const { organism, team, needs, list } of await waitingWork(deps, caller, orgId)) {
    const may = await mayReadPlace(deps, identityOf(caller), organism.id, team.workspaces.shared);
    rows.push(...await Promise.all(list.map(async ({ entry, other, otherTeam }) => {
      const name = line(teamDisplayName(otherTeam, locale, other.name));
      const head = needs === 'take' ? w.sent(name) : w.returned(name);
      const quote = await mayQuote(other.id, otherTeam.workspaces.shared);
      let work: TeamMatter | null | undefined;
      if (may && needs === 'fix') work = await sentItem(deps, reader, organism.id, team, entry);
      if (may && needs === 'take' && quote) work = (await workOf(deps, reader, organism.id, entry))?.item;
      // The person reads the work on the page; its words go to an AI only when the record itself may.
      const value = work?.rec && (await forAiOf(deps, caller.owner, [work.rec])).has(work.rec) ? work.value : undefined;
      const title = line(value?.title);
      if (!title) return `${head}: ${w.untitled}`;
      const missing = missingIn(value).map(line);
      const why = quote ? line(entry.returns.at(-1)?.reason) : w.onPage;
      const more = needs === 'take' ? (missing.length ? ` (${w.missing}: ${missing.join('; ')})` : '') : (why ? ` (${w.reason}: ${why})` : '');
      return `${head}: ${title}${more}`;
    })));
  }
  return { rows, page: rows.length ? w.page(`${config.baseUrl.replace(/\/$/, '')}${teamHandoverPath(orgId)}`) : null };
}
