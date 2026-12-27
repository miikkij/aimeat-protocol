/**
 * @file src/services/team-record/proposals-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a person's proposals to a team are kept until they decide: one record per person
 *   and team in the person's service namespace (services/service-records.ts). Nothing in it is the
 *   team's before the person accepts it, so the other members, the leads included, never see it.
 *
 *   A NO IS REMEMBERED. A dismissed proposal stays in the record, so the same matter is not proposed
 *   again; it leaves with the oldest when the record is full.
 *
 *   IT ENDS. The record is removed when nothing has changed in it for 90 days, and when the organism is
 *   deleted (forgetTeamProposals).
 * @structure TeamProposal · TeamProposalRecord · proposalText · proposalIdOf · proposalsOf · allProposals ·
 *   changeProposals · forgetTeamProposals
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { TeamProposalKind } from '../../models/team-proposal-schemas.js';
import { serviceRecords, isServiceNamespace } from '../service-records.js';
import { emitChange } from '../event-bus.js';

const PREFIX = 'team-proposals.';
/** The record ids of accepted proposals start with this, so the week counts them without a second list. */
export const FROM_WORK_PREFIX = 'work-';
/** Proposals that wait for the person at once in one team. Past this nobody goes through them. */
export const MAX_WAITING_PROPOSALS = 50;
/** Every proposal kept, the dismissed ones included. */
const MAX_KEPT = 200;
const IDLE_TTL_HOURS = 90 * 24;

export interface TeamProposal {
  id: string;
  kind: TeamProposalKind;
  title: string;
  detail: string;
  /** The member a task or a waiting matter is for; empty otherwise. */
  who: string;
  /** Where it came from, in the person's own terms. */
  source: string;
  state: 'proposed' | 'dismissed';
  /** The shown name of the AI that noticed it; empty when the person wrote it. */
  by: string;
  /** The program that AI says it is, for the log of approved results (ai-permission/results.ts). */
  program?: string;
  created_at: string;
  dismissed_at?: string;
  reason?: string;
}

export interface TeamProposalRecord {
  created_at: string;
  updated_at: string;
  /** The person's choice for this team: what their AI proposes goes straight to the team. */
  direct?: boolean;
  items: TeamProposal[];
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const records = (storage: Storage) => serviceRecords<TeamProposalRecord>(storage, PREFIX, {
  parse: v => (isObject(v) && Array.isArray(v.items) ? v as unknown as TeamProposalRecord : null),
});

/** A matter's words without case, punctuation and spacing: two that differ only in those are the same. */
export const proposalText = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** The id is made from the words, so the same matter proposed by two AIs at the same moment is one proposal. */
export function proposalIdOf(kind: TeamProposalKind, title: string): string {
  const digest = createHash('sha256').update(`${kind}\n${proposalText(title)}`).digest();
  return `tp_${[...digest.subarray(0, 16)].map(b => BASE32[b % 32]).join('')}`;
}

const empty = (at: string): TeamProposalRecord => ({ created_at: at, updated_at: at, items: [] });

export async function proposalsOf(storage: Storage, ghii: string, orgId: string): Promise<TeamProposalRecord> {
  return (await records(storage).get(ghii, orgId)) ?? empty(new Date().toISOString());
}

/** The person's proposals in every team, by organism id. */
export async function allProposals(storage: Storage, ghii: string): Promise<{ orgId: string; record: TeamProposalRecord }[]> {
  return (await records(storage).list(ghii)).map(r => ({ orgId: r.key, record: r.value }));
}

/** The oldest dismissed ones leave first when the record is full; what waits is never dropped. */
function trimmed(items: TeamProposal[]): TeamProposal[] {
  if (items.length <= MAX_KEPT) return items;
  const old = items.filter(i => i.state === 'dismissed').sort((a, b) => a.created_at.localeCompare(b.created_at));
  const gone = new Set(old.slice(0, items.length - MAX_KEPT).map(i => i.id));
  return items.filter(i => !gone.has(i.id));
}

/**
 * Change the live record in one conditional write. `change` edits the copy it is given and may run again
 * on a newer value, so it reads nothing but its arguments; a refusal it throws writes nothing.
 */
export async function changeProposals(storage: Storage, ghii: string, orgId: string, change: (r: TeamProposalRecord, at: string) => void): Promise<TeamProposalRecord> {
  const opts: { ttlHours: number | null } = { ttlHours: null };
  const next = await records(storage).update(ghii, orgId, live => {
    const at = new Date().toISOString();
    const r = structuredClone(live ?? empty(at));
    change(r, at);
    r.items = trimmed(r.items);
    r.updated_at = at;
    // A record's hours are counted from its creation (storage), so its age is added to the time it is kept.
    // The person's choice to write straight to the team is a setting, and a setting does not end.
    opts.ttlHours = r.direct ? null : Math.ceil(Math.max(0, Date.now() - Date.parse(r.created_at)) / 3_600_000) + IDLE_TTL_HOURS;
    return r;
  }, opts);
  emitChange('team-proposals', ghii);
  return next;
}

/** The organism is deleted: what its members' AIs proposed to it goes too. */
export async function forgetTeamProposals(storage: Storage, orgId: string, actor: string): Promise<void> {
  const key = `${PREFIX}${orgId}`;
  for (const row of (await storage.listAllMemory({ prefix: key, archived: 'include' })).items) {
    if (row.key === key && isServiceNamespace(row.ownerGaii)) await storage.deleteMemory(row.ownerGaii, key, actor);
  }
}
