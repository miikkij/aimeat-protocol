/**
 * @file src/services/team/tools.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The apps a team uses: a member takes an app into the team's use, the lead of a unit takes
 *   it into use for every team of the unit, and everybody in the team, their AIs included, finds it in
 *   one list with who made it and how many teams use it.
 *
 *   An app is taken into use only when the people it is meant for can open it, so the list holds no app
 *   that answers "not for you". A later change of who opens the app hides it from those it leaves out.
 *
 *   An app's name and description are its owner's words, so an AI reader gets their content risk marks with
 *   them, as in the app list (services/content/app-words-risk.ts). No app is left out for its marks.
 * @structure TeamTool · TeamToolsView · readTeamTools · toolsInShort · useTool · stopTool · useForEveryone · teamToolsPath
 * @version-history
 *   2026-12-28 — An unlisted app that a team uses is no candidate of the teams around it (Jouni, 2026-12-28).
 *   2026-12-28 — The lists carry the content risk marks of other accounts' apps (security review portion 88, F-4).
 *   2026-12-28 — An app opened to the team stays in its tools when its maker's account closes (security review
 *     portion 85, C-4).
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.2.0 — 2026-12-26 — A list reads only the apps it names and those of the teams around; the maker hears of
 *     one account's teams at most five times a day for one app; a lead ends what a lead took into use for all
 *     the unit's teams (security review portion 80, F-4b7fb6cd4d, F-e837e62fd0, F-6f71fe59aa).
 *   v1.1.0 — 2026-12-25 — The candidates take a search and a length, and the answer says when there are more:
 *     an AI got up to 200 of them in one answer, and an app past the 200 newest was never offered.
 *   v1.0.0 — 2026-12-24 — Initial (wish-yhden-tekem-st-ty-kalusta-tulee-kaikkien-ty-kalu).
 */
import type { AppSummaryRecord, Storage } from '../../storage/interface.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import { appListingOf } from '../../storage/types/apps.js';
import type { AimeatConfig } from '../../config.js';
import { accountLimiter } from '../account/limits.js';
import type { CallerContext } from '../caller-context.js';
import { appFromAddress, appSummaries, opensFor } from '../app-access/open-to.js';
import { appAccessOf, keptByOrganism } from '../app-record/access-facts.js';
import { resolveAppUrls } from '../app-address/urls.js';
import { appRowsForReader, type RiskFields } from '../content/app-words-risk.js';
import type { RiskReader } from '../content/risk-read.js';
import { emitChange } from '../event-bus.js';
import { notify } from '../notify.js';
import { isOrganismOwner } from '../place/owners.js';
import { teamOfCaller } from './proposals.js';
import { ProposalRefusal } from '../team-record/proposal-refusal.js';
import { teamDisplayName, type TeamRecord } from '../team-record/record.js';
import { activeLink, leadsOf, requireLead } from './unit-links.js';
import { appUse, dropUse, stateOf, useKey, usesOfTeam, writeUse, type AppUse, type ToolState, type ToolUse } from '../team-record/tools-store.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** Apps in one team's list. Past this nobody finds the one they need. */
export const MAX_TEAM_TOOLS = 100;
const MAX_CANDIDATES = 200;
/** How many of them the read of a whole team lists. */
const IN_SHORT = 30;

/** For an AI reader: the marks of what another account wrote about the app. */
type Marked = Pick<RiskFields, 'content_risk'>;
export interface TeamCandidate extends Marked { app: string; name: string; made_by: string; teams: number }
export interface TeamToolShort extends Marked { app: string; name: string; description: string; url: string | null; made_by: string; used_for: string }

export interface TeamTool extends Marked {
  /** `<owner>/<file name>`. */
  app: string;
  name: string;
  description: string;
  icon: string | null;
  url: string | null;
  made_by: string;
  state: ToolState;
  /** How many teams use it, this one included. */
  teams: number;
  /** Who took it into the team's use and what for; null when only the unit did. */
  used: { by: string; at: string; note: string } | null;
  /** This team is a unit and took it into use for all its teams. */
  for_our_teams: boolean;
  /** The unit that took it into use for all its teams, this one included. */
  from_unit: string | null;
  can_remove: boolean;
}

export interface TeamToolsView {
  organism_id: string;
  team: string;
  you_lead: boolean;
  /** How many teams belong to this one as their unit. */
  teams_in_unit: number;
  tools: TeamTool[];
  /** Apps in the list that you cannot open: their owner has narrowed who opens them. */
  not_open_to_you: number;
  /**
   * Apps the whole team can open and does not use yet: the ones its unit and the unit's teams use (for a
   * unit, the ones its teams use), then the ones opened to the team and your own. `teams` counts the users.
   */
  candidates: TeamCandidate[];
  /** There are more candidates than listed: a search finds them. */
  more_candidates: boolean;
  url: string;
  /** The one line about the marks, for an AI reader; absent when no app here carries one. */
  content_risk_warning?: string;
}

const oneLine = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
export const teamToolsPath = (orgId: string) => `/v1/profile?tab=organisms&org=${encodeURIComponent(orgId)}#team-tools`;
const refOf = (a: { ownerName: string; filename: string }) => `${a.ownerName}/${a.filename}`;
const nameOf = (a: AppSummaryRecord) => a.manifest.name || a.filename;

/** Whether everybody in the team can open the app: anyone, everybody with an account here, or this team, which
 *  keeps an app opened to it when nothing but its maker's closed account hides it. */
function opensForTeam(app: AppSummaryRecord, orgId: string): boolean {
  const access = appAccessOf(app);
  if (access === `organism:${orgId}`) return !app.operatorHidden || keptByOrganism(app);
  return !app.operatorHidden && (access === 'anyone' || access === 'signed-in');
}

/** Which candidates to list: those whose name, file name or description holds `q`, at most `limit` of them. */
export interface CandidateAsk { q?: string; limit?: number }

/** What the team uses, its unit's tools included. */
export async function readTeamTools(deps: Deps, caller: CallerContext, orgId: string, ask: CandidateAsk = {}): Promise<TeamToolsView> {
  const { inUse, near, ...view } = await listTools(deps, caller, orgId);
  const more = await candidatesFor(deps, caller, orgId, inUse, near, ask);
  // The two lists are asked about in one call, so the answer has one warning.
  const { rows, warning } = await withMarks<TeamTool | TeamCandidate>(deps, caller, [...view.tools, ...more.candidates]);
  const inList = view.tools.length;
  return { ...warning, ...view, tools: rows.slice(0, inList) as TeamTool[], candidates: rows.slice(inList), more_candidates: more.more_candidates };
}

/** The rows with the content risk marks of the apps' own words, for the reader who gets them. */
const withMarks = <R extends { app: string; name: string; description?: string; made_by: string }>(deps: Deps, reader: RiskReader, rows: readonly R[]) =>
  appRowsForReader(deps, reader, rows, r => ({ owner: r.made_by, filename: r.app.slice(r.made_by.length + 1), words: [r.name, r.description] }));

async function listTools(deps: Deps, caller: CallerContext, orgId: string): Promise<Omit<TeamToolsView, 'candidates' | 'more_candidates'> & { inUse: Set<string>; near: Map<string, AppUse> }> {
  const { storage, config } = deps;
  const { organism, team, name } = await teamOfCaller(deps, caller, orgId);
  const youLead = isOrganismOwner(organism, caller.owner);
  const locale = (await storage.getGHIIByOwner(caller.owner))?.locale ?? null;
  const link = team.partOf ? await activeLink(storage, orgId, team.partOf.organism_id) : null;
  const active = (t: TeamRecord) => (t.parts ?? []).filter(p => p.state === 'active').map(p => p.organism_id);
  const around = new Set([...active(team), ...(link ? [link.unitOrg.id, ...active(link.unit)] : [])]);
  // What a unit takes into use for all its teams counts for the teams around too, so the unit above theirs is
  // read as well: `near` below keeps of its apps only those.
  const above = link?.unit.partOf?.organism_id;
  const [own, ofUnit] = await Promise.all([usesOfTeam(storage, orgId), link ? usesOfTeam(storage, link.unitOrg.id) : []]);
  const unitUses = ofUnit.filter(r => r.everyone);
  const all = await appUse(storage, {
    apps: [...own, ...unitUses].map(u => u.app_id), teams: above ? [...around, above] : around,
    fresh: new Map([[orgId, own], ...(link ? [[link.unitOrg.id, ofUnit] as const] : [])]),
  });
  const byId = new Map([...all.values()].map(u => [u.app.appId, u]));
  const ids = [...new Set([...own, ...unitUses].map(u => u.app_id))].filter(id => byId.has(id));
  const summaries = await appSummaries(storage, ids.map(id => byId.get(id)!.app));
  const open: { row: AppIdentityRow; app: AppSummaryRecord }[] = [];
  let closed = 0;
  for (const id of ids) {
    const row = byId.get(id)!.app;
    const app = summaries.get(useKey(row.ownerGhii, row.filename));
    if (!app) continue;
    if (await opensFor(storage, config, caller, app)) open.push({ row, app }); else closed++;
  }
  const urls = await resolveAppUrls(config, storage, open.map(o => ({ owner: o.app.ownerName, filename: o.app.filename })));
  const unitName = link ? teamDisplayName(link.unit, locale, link.unitOrg.name) : null;
  const tools = open.map(({ row, app }): TeamTool => {
    const mine = own.find(u => u.app_id === row.appId);
    const use = byId.get(row.appId);
    return {
      app: refOf(app), name: nameOf(app), description: app.manifest.description ?? '', icon: app.manifest.icon ?? null,
      url: urls[refOf(app)] ?? null, made_by: app.ownerName, state: stateOf(use), teams: use?.teams.length ?? 0,
      used: mine ? { by: mine.by, at: mine.at, note: mine.note ?? '' } : null,
      for_our_teams: !!mine?.everyone,
      from_unit: unitUses.some(u => u.app_id === row.appId) ? unitName : null,
      can_remove: !!mine && mayStop(mine, caller.owner, youLead),
    };
  });
  return {
    organism_id: orgId, team: name, you_lead: youLead,
    teams_in_unit: active(team).length,
    tools, not_open_to_you: closed,
    inUse: new Set(ids),
    near: new Map([...all].filter(([, use]) => use.teams.some(id => around.has(id)))),
    url: `${config.baseUrl.replace(/\/+$/, '')}${teamToolsPath(orgId)}`,
  };
}

/**
 * The list for an AI that reads the whole team at once: what each app is, where it is, and what it is used
 * for. `reader` is who reads the words when that is not the caller: the prompt a person copies is for an AI.
 */
export async function toolsInShort(deps: Deps, caller: CallerContext, orgId: string, reader: RiskReader = caller): Promise<{ tools: TeamToolShort[]; content_risk_warning?: string }> {
  const short = (await listTools(deps, caller, orgId)).tools.slice(0, IN_SHORT)
    .map((t): TeamToolShort => ({ app: t.app, name: t.name, description: t.description.slice(0, 300), url: t.url, made_by: t.made_by, used_for: t.used?.note ?? '' }));
  const { rows, warning } = await withMarks(deps, reader, short);
  return { tools: rows, ...warning };
}

async function candidatesFor(deps: Deps, caller: CallerContext, orgId: string, inUse: Set<string>, near: Map<string, AppUse>, ask: CandidateAsk): Promise<Pick<TeamToolsView, 'candidates' | 'more_candidates'>> {
  const { storage } = deps;
  const q = oneLine(ask.q, 200).toLowerCase();
  const limit = Math.min(Math.max(Math.trunc(ask.limit ?? MAX_CANDIDATES) || MAX_CANDIDATES, 1), MAX_CANDIDATES);
  const search = q ? { q } : {};
  const [opened, mine, bound] = await Promise.all([
    storage.listApps({ access: `organism:${orgId}`, viewerGhii: caller.ownerGhii, includeCommunity: true, keptForMembers: true, limit: MAX_CANDIDATES, ...search }),
    storage.listApps({ ownerGaii: caller.ownerGhii, viewerGhii: caller.ownerGhii, limit: MAX_CANDIDATES, ...search }),
    storage.listAppsOfOrganism(orgId, { limit: MAX_CANDIDATES }),
  ]);
  const named = await appSummaries(storage, [...[...near.values()].map(u => u.app), ...bound]);
  // The use of a team around names an app to the others only when its maker lists it; an unlisted one is found
  // by its address, and by the team it belongs to. The caller's own come from `mine`.
  const ofTeam = new Set(bound.map(b => useKey(b.ownerGhii, b.filename)));
  for (const [key, a] of named) if (appListingOf(a) === 'unlisted' && !ofTeam.has(key)) named.delete(key);
  // The same three fields the storage search reads, for the rows that come by their id.
  const matches = (a: AppSummaryRecord) => !q || [a.filename, a.manifest.name, a.manifest.description].some(v => typeof v === 'string' && v.toLowerCase().includes(q));
  const rows = new Map([...[...named.values()].filter(matches), ...opened.apps, ...mine.apps].filter(a => opensForTeam(a, orgId)).map(a => [refOf(a), a]));
  const used = await Promise.all([...inUse].map(id => storage.getAppIdentity(id)));
  for (const u of used) if (u) rows.delete(refOf(u));
  const all = [...rows].map(([app, a]) => ({ app, name: nameOf(a), made_by: a.ownerName, teams: near.get(useKey(a.ownerGaii, a.filename))?.teams.length ?? 0 }))
    .sort((a, b) => b.teams - a.teams);
  const cut = opened.total > opened.apps.length || mine.total > mine.apps.length || bound.length >= MAX_CANDIDATES;
  return { candidates: all.slice(0, limit), more_candidates: cut || all.length > limit };
}

/** The app the caller named, when they may open it. */
async function namedApp(deps: Deps, caller: CallerContext, raw: unknown): Promise<{ row: AppIdentityRow; app: AppSummaryRecord }> {
  const { storage, config } = deps;
  const missing = () => new ProposalRefusal(404, 'APP_NOT_FOUND', 'No app with that name or address that you can open. Give "<owner>/<app>" or the address you open it at.');
  const named = await appFromAddress(storage, config, raw);
  const row = named ? await storage.getAppIdentityByName(named.ownerName, named.filename) : null;
  const app = row ? (await appSummaries(storage, [row])).get(useKey(row.ownerGhii, row.filename)) : undefined;
  if (!row || !app || !(await opensFor(storage, config, caller, app))) throw missing();
  return { row, app };
}

const notOpen = (forWhom: string, app: AppSummaryRecord, caller: CallerContext, how: string) => new ProposalRefusal(409, 'NOT_OPEN_TO_TEAM',
  `${forWhom} cannot open "${nameOf(app)}" yet. ${app.ownerName === caller.owner ? 'It is your owner\'s app: open it' : `Ask ${app.ownerName}, who made it, to open it`} ${how} first (the app's settings, open_to).`);

async function put(deps: Deps, caller: CallerContext, orgId: string, row: AppIdentityRow, change: (live: ToolUse | null) => ToolUse): Promise<boolean> {
  const before = await usesOfTeam(deps.storage, orgId);
  if (before.length >= MAX_TEAM_TOOLS && !before.some(u => u.app_id === row.appId)) {
    throw new ProposalRefusal(409, 'TOO_MANY_TOOLS', `A team's list holds ${MAX_TEAM_TOOLS} apps. Take out the ones nobody uses first.`);
  }
  let first = false;
  await writeUse(deps.storage, orgId, row.appId, live => { first = !live; return change(live); });
  emitChange('organisms');
  return first;
}

/** How many teams use one app. */
const teamsUsing = async (deps: Deps, row: AppIdentityRow): Promise<number> =>
  (await appUse(deps.storage, { apps: [row.appId] })).get(useKey(row.ownerGhii, row.filename))?.teams.length ?? 1;

/**
 * How often one account's teams are news to the maker of one app: taking it into use and out again can go
 * round and round, and the notice names no team, so the maker cannot see who does it.
 */
const makerNoticeTurn = accountLimiter('limit:team-tool-notice', { windowMs: 86_400_000, max: 5 },
  max => `This account has caused ${max} notices about this app in a day.`, key => key);

/** Tell the app's owner that a team took it into use. The team is not named: they may not be in it. */
async function tellMaker(deps: Deps, caller: CallerContext, row: AppIdentityRow, app: AppSummaryRecord): Promise<number> {
  const teams = await teamsUsing(deps, row);
  if (row.ownerGhii !== caller.ownerGhii && (await makerNoticeTurn(`${row.appId} ${caller.owner}`)).ok) {
    await notify(deps.storage, row.ownerGhii, {
      type: 'team_tool_used', link: `/v1/appcat?app=${encodeURIComponent(refOf(app))}`, existingAccountOnly: true,
      title: `A team took your app into use: ${nameOf(app)}`, body: `Teams that use it now: ${teams}.`,
      i18n: { key: 'team_tool_used', vars: { app: nameOf(app), n: String(teams) } },
    });
  }
  return teams;
}

/** Somebody in the team takes an app into the team's use, or corrects what it is used for. */
export async function useTool(deps: Deps, caller: CallerContext, orgId: string, input: { app: unknown; note?: unknown }): Promise<{ team: string; app: string; name: string; teams: number }> {
  const { name } = await teamOfCaller(deps, caller, orgId);
  const { row, app } = await namedApp(deps, caller, input.app);
  if (!opensForTeam(app, orgId)) throw notOpen('Everybody in the team', app, caller, 'to this team or to everybody signed in');
  const note = input.note === undefined ? undefined : oneLine(input.note, 300);
  const first = await put(deps, caller, orgId, row, live => {
    const base = live ?? { organism_id: orgId, app_id: row.appId, by: caller.owner, at: new Date().toISOString() };
    const next: ToolUse = { ...base };
    if (note) next.note = note; else if (note === '') delete next.note;
    return next;
  });
  const teams = first ? await tellMaker(deps, caller, row, app) : await teamsUsing(deps, row);
  return { team: name, app: refOf(app), name: nameOf(app), teams };
}

/** Who takes a use out: whoever made it, or a lead. One that a lead made everybody's in the unit's teams only a lead ends, as useForEveryone does. */
const mayStop = (use: ToolUse, owner: string, leads: boolean): boolean => leads || (use.by === owner && !use.everyone);

/** Whoever took the app into use, or a lead, takes it out of the team's list. The app itself stays. */
export async function stopTool(deps: Deps, caller: CallerContext, orgId: string, input: { app: unknown }): Promise<{ team: string; app: string; removed: boolean }> {
  const { storage, config } = deps;
  const { organism, name } = await teamOfCaller(deps, caller, orgId);
  const named = await appFromAddress(storage, config, input.app);
  const row = named ? await storage.getAppIdentityByName(named.ownerName, named.filename) : null;
  const live = row ? (await usesOfTeam(storage, orgId)).find(u => u.app_id === row.appId) : undefined;
  if (!row || !live) throw new ProposalRefusal(404, 'NOT_FOUND', 'The team does not use an app with that name.');
  if (!mayStop(live, caller.owner, isOrganismOwner(organism, caller.owner))) {
    throw new ProposalRefusal(403, 'LEADS_ONLY', live.everyone
      ? 'A lead took this app into use for all the unit\'s teams, so a lead of the team ends it.'
      : 'The one who took it into use, or a lead of the team, takes it out.');
  }
  await dropUse(storage, orgId, row.appId);
  emitChange('organisms');
  return { team: name, app: refOf(row), removed: true };
}

/** A unit's lead takes an app into use for all the unit's teams, or ends that. */
export async function useForEveryone(deps: Deps, caller: CallerContext, unitId: string, input: { app: unknown; on: boolean }): Promise<{ team: string; app: string; on: boolean; teams: number }> {
  const { storage, config } = deps;
  const { team: unit, name } = await requireLead(deps, caller, unitId);
  const { row, app } = await namedApp(deps, caller, input.app);
  const parts = (unit.parts ?? []).filter(p => p.state === 'active');
  if (!input.on) {
    const live = (await usesOfTeam(storage, unitId)).find(u => u.app_id === row.appId);
    if (live?.everyone) {
      await writeUse(storage, unitId, row.appId, cur => { const next = { ...(cur ?? live) }; delete next.everyone; return next; });
      emitChange('organisms');
    }
    return { team: name, app: refOf(app), on: false, teams: parts.length };
  }
  if (!parts.length) throw new ProposalRefusal(409, 'NO_TEAMS', 'No team belongs to this one, so there is nobody to take it into use for.');
  // The teams' members need not be members of the unit, so an app opened to the unit is not open to them.
  const access = appAccessOf(app);
  if (app.operatorHidden || (access !== 'anyone' && access !== 'signed-in')) throw notOpen('Everybody in the unit\'s teams', app, caller, 'to everybody signed in');
  let fresh = false;
  const now = new Date().toISOString();
  const first = await put(deps, caller, unitId, row, live => {
    fresh = !live?.everyone;
    return { ...(live ?? { organism_id: unitId, app_id: row.appId, by: caller.owner, at: now }), everyone: live?.everyone ?? { by: caller.owner, at: now } };
  });
  if (first) await tellMaker(deps, caller, row, app);
  let teams = 0;
  for (const p of parts) {
    const link = await activeLink(storage, p.organism_id, unitId);
    if (!link) continue;
    teams++;
    if (!fresh) continue;
    for (const to of leadsOf(link.teamOrg, config)) {
      if (to === caller.ownerGhii) continue;
      await notify(storage, to, {
        type: 'team_tool_everyone', link: teamToolsPath(p.organism_id), existingAccountOnly: true, wordsBy: caller.ownerGhii,
        title: `${name} took an app into use for all its teams: ${nameOf(app)}`, body: 'You find it among your team\'s apps.',
        i18n: { key: 'team_tool_everyone', vars: { app: nameOf(app) }, orgVars: { org: p.organism_id, unit: unitId } },
      });
    }
  }
  return { team: name, app: refOf(app), on: true, teams };
}
