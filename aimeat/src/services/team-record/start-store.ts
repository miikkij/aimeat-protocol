/**
 * @file src/services/team-record/start-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When the message that starts a team's work last went to a person, and when they last
 *   brought something to the team (start-message.ts). One record per person and team in the person's own
 *   service namespace. The leads get two sums from it (startResult), and no name.
 * @structure StartRecord · startRecordOf · takeWeek · giveWeekBack · noteTeamAct · startResult · forgetTeamStart
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-viesti-tai-s-hk-posti-her-tt-yhteiseen-ty-h-n).
 */
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { serviceRecords, isServiceNamespace } from '../service-records.js';

const PREFIX = 'team-start.';
export const START_WEEK_MS = 7 * 86_400_000;
const TTL_HOURS = 365 * 24;
const SHOWN_MS = 30 * 86_400_000;
/** The sums are shown from this many messages on, so that they are about the team. */
export const MIN_SHOWN = 3;

export interface StartRecord {
  /** When the latest message went to this person. */
  sent_at?: string;
  /** When they last brought something to the team: an accepted proposal, or a pasted answer. */
  acted_at?: string;
  /** Messages in a row they brought nothing after. */
  unanswered: number;
}

const records = (storage: Storage) => serviceRecords<StartRecord>(storage, PREFIX, {
  parse: v => (v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as object), unanswered: Number((v as StartRecord).unanswered) || 0 } as StartRecord : null),
});

export const startRecordOf = (storage: Storage, ghii: string, orgId: string): Promise<StartRecord | null> => records(storage).get(ghii, orgId);

const within = (r: StartRecord | null, now: number) => !!r?.sent_at && now - Date.parse(r.sent_at) < START_WEEK_MS;
export const sentThisWeek = within;

/** Take this week's one message for the person, in one conditional write. `taken` false: another send has it already. */
export async function takeWeek(storage: Storage, ghii: string, orgId: string, now: number): Promise<{ taken: boolean; before: StartRecord | null }> {
  const out: { taken: boolean; before: StartRecord | null } = { taken: false, before: null };
  await records(storage).update(ghii, orgId, live => {
    out.before = live;
    out.taken = !within(live, now);
    if (!out.taken) return live!;
    return { ...live, sent_at: new Date(now).toISOString(), unanswered: (live?.unanswered ?? 0) + 1 };
  }, { ttlHours: TTL_HOURS });
  return out;
}

/** The message did not reach the person: the week is free again. */
export async function giveWeekBack(storage: Storage, ghii: string, orgId: string, before: StartRecord | null): Promise<void> {
  await records(storage).update(ghii, orgId, live => {
    const next: StartRecord = { ...live, unanswered: before?.unanswered ?? 0 };
    if (before?.sent_at) next.sent_at = before.sent_at; else delete next.sent_at;
    return next;
  }, { ttlHours: TTL_HOURS });
}

/** The person brought something to the team. Never throws: the record they made already stands. */
export async function noteTeamAct(storage: Storage, ghii: string, orgId: string): Promise<void> {
  try {
    await records(storage).update(ghii, orgId, live => ({ ...live, acted_at: new Date().toISOString(), unanswered: 0 }), { ttlHours: TTL_HOURS });
  } catch (err) {
    logger.warn('team: the act was not noted beside the start message', { error: String(err) });
  }
}

/** The message rows of one team, every member's. */
async function rowsOf(storage: Storage, orgId: string) {
  const key = `${PREFIX}${orgId}`;
  return (await storage.listAllMemory({ prefix: key, archived: 'include' })).items.filter(r => r.key === key && isServiceNamespace(r.ownerGaii));
}

/** The messages of the last 30 days, and how many of those people brought something to the team within seven days. Null under MIN_SHOWN. */
export async function startResult(storage: Storage, orgId: string, now = Date.now()): Promise<{ sent: number; brought: number } | null> {
  const sent = (await rowsOf(storage, orgId)).map(r => r.value as unknown as StartRecord).filter(r => r.sent_at && now - Date.parse(r.sent_at) < SHOWN_MS);
  if (sent.length < MIN_SHOWN) return null;
  const brought = sent.filter(r => r.acted_at && r.acted_at > r.sent_at! && Date.parse(r.acted_at) - Date.parse(r.sent_at!) < START_WEEK_MS);
  return { sent: sent.length, brought: brought.length };
}

/** The organism is deleted: what was kept about messages to its members goes too. */
export async function forgetTeamStart(storage: Storage, orgId: string, actor: string): Promise<void> {
  for (const row of await rowsOf(storage, orgId)) await storage.deleteMemory(row.ownerGaii, row.key, actor);
}
