/**
 * @file src/services/notifications/agent-gone.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A removed agent's questions leave the person's bell: every button of an open notice
 *   that calls the agent's own address (/v1/agents/<name>/...) goes, and a notice with no such button
 *   left that called anything is marked answered as `outdated` (services/notifications/answers.ts).
 *
 *   WHY. Removing an agent left its open permission question in the bell with Allow and Don't allow
 *   (found on aimeat.io on 2026-11-29). A notice cannot be removed one at a time, and Clear all takes
 *   the person's other notices with it. Four kinds of notice carry such a button: the permission ask
 *   and the unread-message ask (services/permission/permission-ask-notice.ts), the task that waits for the
 *   person's OK (services/task/start-notice.ts) and the mail-reading permission per agent
 *   (services/connections/mail-read-consent.ts). The address names the agent by its NAME, so a new agent given
 *   the same name later would have received what an old button gave: the buttons are taken away, not
 *   only made harmless by the agent being gone.
 *
 *   WHY BY ADDRESS AND NOT BY KIND. The kinds above are the ones that exist today; any notice that
 *   acts on an agent does so through its address, so the rule holds for a kind written later. A
 *   notice that names several agents (the mail-reading permission) keeps the buttons of the others.
 * @structure agentAddressPrefix(name) · retireAgentNotices(storage, ownerGhii, agentName, before)
 * @usage await retireAgentNotices(storage, ownerGhiiOf(agent.gaii), agent.name);   // after the agent is deleted
 * @version-history
 *   v1.1.0 — 2026-12-22 — Throws when a notice could not be written, and takes the time of the removal: a
 *     removal that stopped is finished later (security review portion 31, round 11).
 *   v1.0.0 — 2026-11-29 — Initial (wish-agentin-poisto-merkitsee-sen-avoimet-lupakysymykset-vastatui).
 */
import type { Storage } from '../../storage/interface.js';
import { listOwnerNotificationRecords } from './sweeps.js';
import { emitChange } from '../event-bus.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import type { NotifAnswer } from './answers.js';

interface StoredAction { kind?: string; endpoint?: string }
interface StoredNotice { id?: string; answered?: unknown; actions?: StoredAction[] }

/** The start of every address that acts on the agent `name`. */
export function agentAddressPrefix(name: string): string {
  return `/v1/agents/${encodeURIComponent(name)}/`;
}

const callsAgent = (a: StoredAction, prefix: string) => a.kind === 'api' && typeof a.endpoint === 'string' && a.endpoint.startsWith(prefix);

/**
 * Take the removed agent's buttons off the owner's open notices; a notice left with no button that
 * calls anything is answered `outdated`. Notices written after `before` stay. Answers how many notices
 * changed. Throws when one could not be written: the removal keeps the step open then, and runs it again
 * (services/agent/stop-removed-agent.ts).
 */
export async function retireAgentNotices(storage: Storage, ownerGhii: string, agentName: string, before?: string): Promise<number> {
  const prefix = agentAddressPrefix(agentName);
  const touches = (v: StoredNotice | null | undefined) => !!v && !v.answered && (v.actions ?? []).some((a) => callsAgent(a, prefix));
  const rows = (await listOwnerNotificationRecords(storage, ownerGhii))
    .filter((r) => touches(r.value as StoredNotice) && (before === undefined || r.createdAt <= before));
  let changed = 0;
  for (const r of rows) {
    // On the version read, so a button pressed at the same moment is not lost.
    const written = await updateMemoryRecord(storage, ownerGhii, r.key, (rec) => {
      const v = rec?.value as StoredNotice | undefined;
      if (!rec || !touches(v)) return UNCHANGED;
      const kept = (v!.actions ?? []).filter((a) => !callsAgent(a, prefix));
      if (kept.some((a) => a.kind === 'api')) return { value: { ...v, actions: kept } };
      const answered: NotifAnswer = { outcome: 'outdated', by: null, at: new Date().toISOString() };
      return { value: { ...v, actions: [], answered } };
    });
    if (written) changed++;
  }
  if (changed) emitChange('notifications', ownerGhii);
  return changed;
}
