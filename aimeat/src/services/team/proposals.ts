/**
 * @file src/services/team/proposals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The team's picture fills from the work itself. A member's AI notices in their
 *   conversation, mail or notes what belongs to the team (a decision, an open matter, somebody's task,
 *   something that waits for a person) and proposes it. The member says yes or no, and a yes writes the
 *   record into the team's workspaces through writeWorkspaceDraftsOp, the write path every surface takes,
 *   so the member's own rights, the schemas and the provenance hold.
 *
 *   ONLY THE MEMBER SEES A PROPOSAL (proposals-store.ts). What a person's AI noticed in their own work is
 *   theirs until they say yes; no count of what they left out reaches anybody else.
 *
 *   NO MATTER TWICE. A proposal is compared with the team's records the member may read, with what
 *   already waits and with what they said no to. The same words are left out with the reason; a matter
 *   that only resembles one in the team is proposed with that record named, and the person decides.
 *
 *   A PERSON IN THE LOOP IS THE PERSON'S CHOICE. `accept` writes at once when they already said yes, and
 *   the `direct` mode writes everything their AI proposes to that team. Both use the permission that lets
 *   an AI write the team's workspaces directly today, so neither opens anything new.
 * @structure ProposalRefusal · teamOfCaller · readProposals · proposeToTeam · acceptProposals ·
 *   dismissProposals · setProposalMode · proposalsWaiting · teamProposalPath
 * @version-history
 *   2026-12-28 — The record made beside a withheld one keeps its id when the same call is made again, so an
 *     agent's yes goes on after its approval (security review portion 88).
 *   2026-12-27 — ProposalRefusal moved to team-record/proposal-refusal.ts (folder boundaries).
 *   v1.3.0 — 2026-12-24 — An agent the organism does not admit gets no team; a yes never writes over a record that is there.
 *   v1.2.0 — 2026-12-24 — A person's yes to what their AI proposed is logged where a permission to use AI is written down (ai-permission/results.ts).
 *   v1.1.0 — 2026-12-24 — Kinds `blocker` and `risk`: an open matter of the team that stops or threatens the work.
 *   v1.0.0 — 2026-12-24 — Initial (wish-tiimin-tila-t-yttyy-ty-st).
 */
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { MAX_PROPOSALS_AT_ONCE, TEAM_PROPOSAL_KINDS, type TeamProposalKind } from '../../models/team-proposal-schemas.js';
import { localAccountOf, parseGaiiLoose } from '../../utils/gaii.js';
import { readerFor } from '../classification/reader.js';
import { programOfAgent } from '../classification/permission-gate.js';
import { noteResultApproved } from '../ai-permission/results.js';
import { emitChange } from '../event-bus.js';
import { agentBarred } from '../place/agent-access.js';
import { writeWorkspaceDraftsOp } from '../workspace/tool-ops.js';
import { workspaceCallerOf } from '../workspace/ops-caller.js';
import { freeId, recordStored } from './internal/free-id.js';
import { identityOf, matterById, teamMatters } from './internal/matters-read.js';
import { readTeamRecord, teamDisplayName, type TeamRecord } from '../team-record/record.js';
import {
  allProposals, changeProposals, proposalIdOf, proposalsOf, proposalText, FROM_WORK_PREFIX, MAX_WAITING_PROPOSALS, type TeamProposal,
} from '../team-record/proposals-store.js';
import { noteTeamAct } from '../team-record/start-store.js';
import { ProposalRefusal } from '../team-record/proposal-refusal.js';

type Deps = { storage: Storage; config: AimeatConfig };

const recordIdOf = (p: TeamProposal) => `${FROM_WORK_PREFIX}${p.id.slice(3)}`;

/** Where the member goes through them on this node. */
export const teamProposalPath = (orgId: string) => `/v1/profile?tab=organisms&org=${encodeURIComponent(orgId)}#team-proposals`;

export interface CallerTeam { organism: OrganismRecord; team: TeamRecord; name: string }

/** The team, for an active member of it. Anybody else gets the same answer as for no team at all. */
export async function teamOfCaller(deps: Deps, caller: CallerContext, orgId: string): Promise<CallerTeam> {
  if (!caller.owner || caller.visitor || caller.anonymous) throw new ProposalRefusal(403, 'FORBIDDEN', 'Teams belong to an account of this node.');
  const membership = await deps.storage.getMembership(orgId, caller.owner);
  const organism = membership?.status === 'active' ? await deps.storage.getOrganism(orgId) : null;
  const team = organism && !organism.archived ? await readTeamRecord(deps.storage, orgId) : null;
  // An agent the organism does not admit is no member of it, whoever its owner is.
  if (!organism || !team || agentBarred(organism, caller.principal)) throw new ProposalRefusal(404, 'NOT_FOUND', 'No team with that organism_id that you are in.');
  const locale = (await deps.storage.getGHIIByOwner(caller.owner))?.locale ?? null;
  return { organism, team, name: teamDisplayName(team, locale, organism.name) };
}

interface TeamLine { kind: TeamProposalKind; id: string; title: string; plain: string; words: Set<string> }

const wordsOf = (plain: string) => new Set(plain.split(' ').filter(w => w.length > 2));

/** Every matter of the team the caller may read, with the words it is compared on. */
async function teamLines(deps: Deps, caller: CallerContext, orgId: string, team: TeamRecord): Promise<TeamLine[]> {
  const m = await teamMatters(deps, readerFor(deps, caller.auth), identityOf(caller), orgId, team.workspaces);
  const line = (kind: TeamProposalKind) => (r: { id: string; value: Record<string, unknown> }): TeamLine[] => {
    const title = typeof r.value.title === 'string' ? r.value.title : '';
    const plain = proposalText(title);
    return plain ? [{ kind, id: r.id, title, plain, words: wordsOf(plain) }] : [];
  };
  return [...m.decisions.flatMap(line('decision')), ...m.items.flatMap(line('open')), ...m.waiting.flatMap(line('waiting'))];
}

/** A task, a blocker and a risk are open matters in the team; the kind of record is what is compared. */
const spaceOf = (kind: TeamProposalKind) => (kind === 'decision' || kind === 'waiting' ? kind : 'open');
/** So large a share of the words of both must be the same before a person is told that two matters resemble each other. */
const ALIKE = 0.6;

function resembles(plain: string, kind: TeamProposalKind, lines: TeamLine[]): TeamLine | null {
  const words = wordsOf(plain);
  if (words.size < 2) return null;
  let best: { line: TeamLine; share: number } | null = null;
  for (const line of lines) {
    if (line.kind !== spaceOf(kind)) continue;
    const both = [...words].filter(w => line.words.has(w)).length;
    const share = both / (words.size + line.words.size - both);
    if (share >= ALIKE && share > (best?.share ?? 0)) best = { line, share };
  }
  return best?.line ?? null;
}

export interface ProposalRow {
  id: string; kind: TeamProposalKind; title: string; detail: string; who: string; source: string; by: string; created_at: string;
  /** A matter of the team with nearly the same words. */
  like?: { id: string; title: string };
}

const rowOf = (p: TeamProposal, lines: TeamLine[]): ProposalRow => {
  const like = resembles(proposalText(p.title), p.kind, lines);
  return {
    id: p.id, kind: p.kind, title: p.title, detail: p.detail, who: p.who, source: p.source, by: p.by, created_at: p.created_at,
    ...(like ? { like: { id: like.id, title: like.title } } : {}),
  };
};

export interface ProposalList { organism_id: string; team: string; direct: boolean; proposals: ProposalRow[]; url: string }

/** What waits for the person's yes in one team, the newest first. */
export async function readProposals(deps: Deps, caller: CallerContext, orgId: string): Promise<ProposalList> {
  const { team, name } = await teamOfCaller(deps, caller, orgId);
  const record = await proposalsOf(deps.storage, caller.ownerGhii, orgId);
  const open = record.items.filter(i => i.state === 'proposed').sort((a, b) => b.created_at.localeCompare(a.created_at));
  const lines = open.length ? await teamLines(deps, caller, orgId, team) : [];
  return {
    organism_id: orgId, team: name, direct: record.direct === true, proposals: open.map(p => rowOf(p, lines)),
    url: `${deps.config.baseUrl.replace(/\/$/, '')}${teamProposalPath(orgId)}`,
  };
}

const oneLine = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const words = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** The proposal as its record in the team, and the workspace it belongs in. */
function recordOf(p: TeamProposal, team: TeamRecord, owner: string): { ws: string; space: string; id: string; value: Record<string, unknown> } {
  const id = recordIdOf(p);
  if (p.kind === 'decision') {
    return { ws: team.workspaces.decisions, space: 'decision', id, value: { id, title: p.title, decision: p.title, ...(p.detail ? { why: p.detail } : {}), date: p.created_at.slice(0, 10), by: owner } };
  }
  if (p.kind === 'waiting') {
    return { ws: team.workspaces.waiting, space: 'waiting', id, value: { id, title: p.title, kind: 'other', status: 'open', by: owner, for: p.who || owner, ...(p.detail ? { detail: p.detail } : {}) } };
  }
  return { ws: team.workspaces.shared, space: 'item', id, value: { id, title: p.title, status: 'open', ...(p.kind === 'open' ? {} : { owner: p.who || owner }), ...(p.kind === 'blocker' || p.kind === 'risk' ? { kind: p.kind } : {}), ...(p.detail ? { notes: p.detail } : {}) } };
}

/** The namespace each space of a team keeps its records under (data/team-kit.ts). */
const SPACE_NS: Record<string, string> = { decision: 'shared.decisions', waiting: 'shared.waiting', item: 'shared.items' };

/** `record`: the team's record of it, which was there already when somebody else said yes to the same words first. */
export interface WrittenProposal { id: string; kind: TeamProposalKind; title: string; workspace: string; record: string }

/** Write the proposals into the team. A workspace that refuses stops with its own code and reason, naming what is already written. */
async function writeToTeam(deps: Deps, caller: CallerContext, orgId: string, team: TeamRecord, chosen: TeamProposal[]): Promise<WrittenProposal[]> {
  const opsCaller = workspaceCallerOf({ principal: caller.principal, ownerName: caller.owner, roles: [...caller.roles], scopes: caller.scopes }, deps.config);
  const byWs = new Map<string, { p: TeamProposal; r: ReturnType<typeof recordOf> }[]>();
  for (const p of chosen) {
    const r = recordOf(p, team, caller.owner);
    byWs.set(r.ws, [...(byWs.get(r.ws) ?? []), { p, r }]);
  }
  const written: WrittenProposal[] = [];
  const reader = readerFor(deps, caller.auth);
  for (const [ws, all] of byWs) {
    const group: typeof all = [];
    for (const { p, r } of all) {
      // The id comes from the words, so another member's yes to the same words may have made the record already.
      const prefix = `organism.${orgId}.w.${ws}.${SPACE_NS[r.space]}.`;
      const { stored, shown } = await matterById(deps, reader, prefix, r.id);
      if (shown) written.push({ id: p.id, kind: p.kind, title: p.title, workspace: ws, record: r.id });
      // Withheld from this caller: a record of its own, so that the one they cannot see stays as it is.
      else if (stored) {
        const id = await freeId([caller.principal, p.id, p.title, p.detail, p.who], d => `${r.id}-${d.slice(0, 12)}`, free => recordStored(deps.storage, `${prefix}${free}`));
        group.push({ p, r: { ...r, id, value: { ...r.value, id } } });
      } else group.push({ p, r });
    }
    if (!group.length) continue;
    const got = await writeWorkspaceDraftsOp(deps, opsCaller, {
      organismId: orgId, ws, items: group.map(({ r }) => ({ space: r.space, id: r.id, value: r.value })), pipeline: 'team.proposal',
    });
    if (!got.ok) {
      await settleWritten(deps, caller, orgId, written);
      throw new ProposalRefusal(got.status ?? 400, got.code ?? 'REFUSED', `${got.message ?? 'The team refused the write.'}${written.length ? ` Already in the team: ${written.length}.` : ''}`);
    }
    for (const { p, r } of group) if (p.program) await noteResultApproved(deps.storage, { orgId, ws, program: p.program, approver: caller.principal, what: `shared.${r.space}` });
    written.push(...group.map(({ p, r }) => ({ id: p.id, kind: p.kind, title: p.title, workspace: ws, record: r.id })));
  }
  await settleWritten(deps, caller, orgId, written);
  return written;
}

/** What is in the team is no longer a proposal: the team's own record is the one that counts. */
async function settleWritten(deps: Deps, caller: CallerContext, orgId: string, written: WrittenProposal[]): Promise<void> {
  if (!written.length) return;
  const ids = new Set(written.map(w => w.id));
  await changeProposals(deps.storage, caller.ownerGhii, orgId, r => { r.items = r.items.filter(i => !ids.has(i.id)); });
  await noteTeamAct(deps.storage, caller.ownerGhii, orgId);
  emitChange('organisms');
}

export interface LeftOut { title: string; reason: 'in_team' | 'already_proposed' | 'dismissed' | 'no_title' | 'no_such_member'; record?: string }

/** Propose what belongs to the team. It waits for the person, unless they said yes already or chose the direct mode. */
export async function proposeToTeam(deps: Deps, caller: CallerContext, orgId: string, raw: unknown, accept: boolean): Promise<{
  team: string; proposed: ProposalRow[]; left_out: LeftOut[]; written: WrittenProposal[]; waiting: number; url: string;
}> {
  const { team, name } = await teamOfCaller(deps, caller, orgId);
  const items = Array.isArray(raw) ? raw as Record<string, unknown>[] : [];
  if (!items.length || items.length > MAX_PROPOSALS_AT_ONCE) throw new ProposalRefusal(400, 'INVALID_INPUT', `items is a list of 1 to ${MAX_PROPOSALS_AT_ONCE} proposals.`);
  const lines = await teamLines(deps, caller, orgId, team);
  const members = new Set((await deps.storage.listMembers(orgId)).filter(m => m.status === 'active').map(m => m.ghii));
  const by = caller.inPerson ? '' : (parseGaiiLoose(caller.principal).agent ?? '');
  const program = by ? programOfAgent(await deps.storage.getAgent(caller.principal)) || 'unknown' : '';
  const at = new Date().toISOString();
  const before: LeftOut[] = [];
  const fresh: TeamProposal[] = [];
  for (const i of items) {
    const kind = i?.kind as TeamProposalKind;
    if (!TEAM_PROPOSAL_KINDS.includes(kind)) throw new ProposalRefusal(400, 'INVALID_INPUT', `kind is one of ${TEAM_PROPOSAL_KINDS.join(', ')}.`);
    const title = oneLine(i.title, 300);
    const plain = proposalText(title);
    if (!plain) { before.push({ title, reason: 'no_title' }); continue; }
    const named = oneLine(i.who, INPUT_LIMITS.id);
    const who = kind !== 'decision' && kind !== 'open' ? (named ? localAccountOf(named) ?? named : caller.owner) : '';
    if (who && !members.has(who)) { before.push({ title, reason: 'no_such_member' }); continue; }
    const same = lines.find(l => l.kind === spaceOf(kind) && l.plain === plain);
    if (same) { before.push({ title, reason: 'in_team', record: same.id }); continue; }
    fresh.push({ id: proposalIdOf(kind, title), kind, title, detail: words(i.detail, 2000), who, source: oneLine(i.source, 200), state: 'proposed', by, ...(program ? { program } : {}), created_at: at });
  }
  let added: TeamProposal[] = [];
  let leftNow: LeftOut[] = [];
  let direct = false;
  const record = await changeProposals(deps.storage, caller.ownerGhii, orgId, r => {
    added = []; leftNow = []; direct = r.direct === true;
    for (const p of fresh) {
      const live = r.items.find(x => x.id === p.id);
      // The person's own yes counts over an earlier no; an AI's repeat of a refused proposal does not.
      if (live?.state === 'dismissed' && !accept && !caller.inPerson) { leftNow.push({ title: p.title, reason: 'dismissed' }); continue; }
      if (live?.state === 'proposed' && !accept) { leftNow.push({ title: p.title, reason: 'already_proposed' }); continue; }
      if (added.some(a => a.id === p.id)) continue;
      r.items = [...r.items.filter(x => x.id !== p.id), p];
      added.push(p);
    }
    if (r.items.filter(x => x.state === 'proposed').length > MAX_WAITING_PROPOSALS) {
      throw new ProposalRefusal(409, 'TOO_MANY_PROPOSALS', `${MAX_WAITING_PROPOSALS} proposals can wait in one team. Go through them with the person before you propose more.`);
    }
  });
  const written = (accept || direct) && added.length ? await writeToTeam(deps, caller, orgId, team, added) : [];
  const gone = new Set(written.map(w => w.id));
  return {
    team: name, proposed: added.filter(p => !gone.has(p.id)).map(p => rowOf(p, lines)), left_out: [...before, ...leftNow], written,
    waiting: record.items.filter(x => x.state === 'proposed' && !gone.has(x.id)).length,
    url: `${deps.config.baseUrl.replace(/\/$/, '')}${teamProposalPath(orgId)}`,
  };
}

const idList = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);

/** The person's yes: the named proposals become records of the team. New words go with one proposal only. */
export async function acceptProposals(deps: Deps, caller: CallerContext, orgId: string, input: { ids: unknown; title?: unknown; detail?: unknown }): Promise<{ team: string; written: WrittenProposal[]; not_found: string[] }> {
  const { team, name } = await teamOfCaller(deps, caller, orgId);
  const ids = idList(input.ids);
  if (!ids.length) throw new ProposalRefusal(400, 'INVALID_INPUT', 'ids names the proposals to accept.');
  const title = input.title === undefined ? null : oneLine(input.title, 300);
  const detail = input.detail === undefined ? null : words(input.detail, 2000);
  if ((title !== null || detail !== null) && ids.length !== 1) throw new ProposalRefusal(400, 'INVALID_INPUT', 'title and detail change the words of one proposal: name one id.');
  if (title !== null && !proposalText(title)) throw new ProposalRefusal(400, 'INVALID_INPUT', 'title is needed.');
  const record = await proposalsOf(deps.storage, caller.ownerGhii, orgId);
  const chosen = record.items.filter(i => i.state === 'proposed' && ids.includes(i.id))
    .map(i => ({ ...i, ...(title !== null ? { title } : {}), ...(detail !== null ? { detail } : {}) }));
  const written = chosen.length ? await writeToTeam(deps, caller, orgId, team, chosen) : [];
  return { team: name, written, not_found: ids.filter(id => !chosen.some(c => c.id === id)) };
}

/** The person's no. The same matter is not proposed again. */
export async function dismissProposals(deps: Deps, caller: CallerContext, orgId: string, input: { ids: unknown; reason?: unknown }): Promise<{ team: string; dismissed: string[]; not_found: string[] }> {
  const { name } = await teamOfCaller(deps, caller, orgId);
  const ids = idList(input.ids);
  if (!ids.length) throw new ProposalRefusal(400, 'INVALID_INPUT', 'ids names the proposals to leave out.');
  const reason = oneLine(input.reason, 300);
  let done: string[] = [];
  await changeProposals(deps.storage, caller.ownerGhii, orgId, (r, at) => {
    done = [];
    for (const p of r.items) {
      if (p.state !== 'proposed' || !ids.includes(p.id)) continue;
      p.state = 'dismissed'; p.dismissed_at = at;
      if (reason) p.reason = reason;
      done.push(p.id);
    }
  });
  return { team: name, dismissed: done, not_found: ids.filter(id => !done.includes(id)) };
}

/** The person's choice for this team: ask each time, or let their AI write straight to it. */
export async function setProposalMode(deps: Deps, caller: CallerContext, orgId: string, direct: boolean): Promise<{ team: string; direct: boolean }> {
  const { name } = await teamOfCaller(deps, caller, orgId);
  await changeProposals(deps.storage, caller.ownerGhii, orgId, r => { if (direct) r.direct = true; else delete r.direct; });
  return { team: name, direct };
}

/** What waits in every team the person is in, one entry per team: the Home page's row and aimeat_home_waiting. */
export async function proposalsWaiting(deps: Deps, caller: CallerContext): Promise<{ organism_id: string; team: string; count: number; first: string; at: string }[]> {
  const out: { organism_id: string; team: string; count: number; first: string; at: string }[] = [];
  for (const { orgId, record } of await allProposals(deps.storage, caller.ownerGhii)) {
    const open = record.items.filter(i => i.state === 'proposed').sort((a, b) => a.created_at.localeCompare(b.created_at));
    if (!open.length) continue;
    try {
      const { name } = await teamOfCaller(deps, caller, orgId);
      out.push({ organism_id: orgId, team: name, count: open.length, first: open[0].title, at: open[0].created_at });
    } catch (err) {
      // The person has left the team: nothing of it waits for them, and the record ends by itself.
      if (!(err instanceof ProposalRefusal)) throw err;
    }
  }
  return out;
}

export interface ProposalFailure { ok: false; status: number; code: string; message: string }

/** Run one operation and answer its refusal; any other error passes through. */
export async function answeringProposal<T>(run: () => Promise<T>): Promise<{ ok: true; data: T } | ProposalFailure> {
  try {
    return { ok: true, data: await run() };
  } catch (err) {
    if (err instanceof ProposalRefusal) return { ok: false, status: err.status, code: err.code, message: err.message };
    throw err;
  }
}
