/**
 * @file src/services/owner/names-left-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Once per node, after it answers requests: the names that account erasures before
 *   2026-12-25 left in other people's records are settled (security review portion 59).
 *
 *   WHY. Before that day an erasure left the person's name in the link of a contact card, in a help
 *   question they answered or were referred for, in marks on posts and messages, and in the labels and
 *   approvals of an organism. An account name is released for reuse, so the next account of the name got
 *   the mail for the card and was read as the author of the rest.
 *
 *   POSITIVE EVIDENCE ONLY (storage/names-left.ts):
 *   - Settled: a name of this node that no account holds, as an erasure settles it now; and the link of
 *     a contact last written before the account that holds the name was made.
 *   - Asked: any other row written under a held name before that account was made. It stays, and one
 *     incident on the Security page lists each such name, with 'pseudonymise' or 'keep'.
 *   - Left: everything else, and a mark on a board post under a held name, because a mark has no time.
 *
 *   Each page is one transaction of its own, so requests run between two pages. A step that throws
 *   leaves no finished record, and the next start does the rest. The record keeps counts, never a name.
 * @structure NAMES_LEFT_KEY · NAMES_LEFT_INCIDENT_TYPE · settleNamesLeftOnce(storage, config) · settleOlderNameEntry()
 * @usage queueAfterListen('names of erased accounts', () => settleNamesLeftOnce(storage, config));
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { erasedPartyPseudonym } from '../../storage/erased-party.js';
import { LEFT_NAME_PARTS, type LeftNamePart } from '../../storage/names-left.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { recordSecurityIncident, type IncidentEntry } from '../security-incident.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const NAMES_LEFT_KEY = 'migrations.2026-12-25.names-of-erased-accounts';

/** The incident's type, which services/incident-decisions.ts dispatches on. */
export const NAMES_LEFT_INCIDENT_TYPE = 'erased_account_names';

/** Rows read in one page, so in one transaction. */
const PAGE = 500;

/** How each part reads in the incident's English line. */
const PART_WORDS: Record<LeftNamePart, string> = {
  contacts: 'contacts', help_answers: 'help questions answered', help_referrals: 'help referrals', message_marks: 'marks on messages',
  board_marks: 'marks on posts', labels: 'classification labels', approvals: 'approvals',
};

type Counts = Partial<Record<LeftNamePart, number>>;

export interface NamesLeftResult {
  /** Rows settled, by part. */
  settled: Counts;
  /** Names with rows older than their account, now on the Security page. */
  asked: number;
}

/** One name whose older rows may be an earlier account's, as an entry of the incident. */
async function entryOf(storage: Storage, nodeId: string, name: string, counts: Counts): Promise<IncidentEntry> {
  const registered = (await storage.getOwner(name))?.createdAt ?? '';
  const rows = Object.values(counts).reduce((a, b) => a + b, 0);
  const parts = LEFT_NAME_PARTS.filter(p => counts[p]).map(p => `${counts[p]} ${PART_WORDS[p]}`).join(', ');
  return {
    // `<group>/<account>`, the form an erasure of that account replaces (services/incident/person-names.ts).
    id: `names/${name}`, kind: 'names_in_records', where: `${name}@${nodeId}`, action: 'pseudonymise', status: 'open',
    what: `${rows} record(s) of other people name ${name}@${nodeId} and were written before the account was registered on ${registered}: ${parts}`,
    params: { account: name, registered, rows, parts, pseudonym: erasedPartyPseudonym() },
  };
}

async function askOperator(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, entries: IncidentEntry[]): Promise<void> {
  await recordSecurityIncident(storage, config, {
    type: NAMES_LEFT_INCIDENT_TYPE,
    code: 'RECORDS_OLDER_THAN_HOLDER',
    actorGhii: `system@${config.nodeId}`,
    actorName: 'node',
    source: 'boot',
    detail: `${entries.length} account name(s) stand in other people's records written before the account that has the name now was registered. `
      + 'They may name an earlier account of the same name: an account erased before 2026-12-25 stayed in these records. Nothing was changed. '
      + 'Decide each one: "pseudonymise" (the records name an earlier account: the older ones take a pseudonym or lose the name, and a request nobody decided goes) '
      + 'or "keep" (they name the current account), on the Security page, or with POST /v1/admin/security/incidents/{id}/resolve '
      + '{ "name": "<entry id>", "resolution": "pseudonymise" | "keep" }.',
    params: { count: String(entries.length) },
    entries,
  });
  logger.warn(`${entries.length} account name(s) stand in records older than the account; see the Security page`);
}

/** Settle the names older erasures left. Null when the step ran before or runs in another process. */
export async function settleNamesLeftOnce(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>): Promise<NamesLeftResult | null> {
  const { nodeId } = config;
  const claim = await claimOnceOnlyStep(storage, `system@${nodeId}`, NAMES_LEFT_KEY);
  if (!claim) return null;
  try {
    // One pseudonym per name through the whole step, as one erasure draws one.
    const pseudonyms = new Map<string, string>();
    const pseudonymOf = (name: string): string => {
      const drawn = pseudonyms.get(name) ?? erasedPartyPseudonym();
      pseudonyms.set(name, drawn);
      return drawn;
    };
    const settled: Counts = {};
    const older = new Map<string, Counts>();
    for (const part of LEFT_NAME_PARTS) {
      for (let after: string[] | null = null; ;) {
        const page = await storage.settleNamesLeftInOthers({ nodeId, part, after, limit: PAGE, pseudonymOf });
        if (page.changed) settled[part] = (settled[part] ?? 0) + page.changed;
        for (const [name, rows] of Object.entries(page.older)) {
          const counts = older.get(name) ?? {};
          older.set(name, { ...counts, [part]: (counts[part] ?? 0) + rows });
        }
        if (!page.next) break;
        after = page.next;
      }
    }
    const entries: IncidentEntry[] = [];
    for (const [name, counts] of [...older].sort(([a], [b]) => a.localeCompare(b))) entries.push(await entryOf(storage, nodeId, name, counts));
    if (entries.length) await askOperator(storage, config, entries);
    await claim.finish({ state: 'done', at: new Date().toISOString(), settled, asked: entries.length });
    if (Object.keys(settled).length) logger.info('Settled the names older account erasures left in other people\'s records', { ...settled });
    return { settled, asked: entries.length };
  } catch (err) {
    await claim.release();
    throw err;
  }
}

/** Carry out 'pseudonymise' on one entry: the rows older than the account that has the name now (services/incident-decisions.ts). */
export async function settleOlderNameEntry(storage: Storage, config: AimeatConfig, entry: IncidentEntry): Promise<string> {
  const name = String(entry.params?.account ?? '');
  const pseudonym = String(entry.params?.pseudonym ?? '') || erasedPartyPseudonym();
  const rows = await storage.settleNamesOlderThanHolder({ name, nodeId: config.nodeId, pseudonym });
  return rows ? `${rows} record(s) older than the account no longer name ${name}@${config.nodeId}` : `no record older than the account named ${name}@${config.nodeId} any more`;
}
